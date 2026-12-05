(function () {
    'use strict';

    const ROOM_KEY = 'wardrobe_storage_rooms_v1';
    const MODE_KEY = 'wardrobe_workspace_mode_v1';
    const COLLAPSE_KEY = 'wardrobe_storage_collapse_v1';
    const MAX_SCENE_EDGE = 1920;
    let popoverResizeObserver = null;
    let activePopoverWrap = null;
    let popoverFrame = 0;
    let viewportController = null;
    const state = {
        rooms: [],
        activeRoomId: null,
        interaction: 'browse',
        selectedMarkerId: null,
        selectedItemId: null,
        trackingMarkerId: null,
        trackingItemId: null,
        trackingPulse: false,
        zoom: 1,
        panX: 0,
        panY: 0,
        addingMarker: false,
        viewportRoomId: null,
        initialized: false,
        rendered: false,
        dirty: true,
        saveTimer: 0,
        toastTimer: 0,
        trackingTimer: 0,
        trayQuery: '',
        trayScope: 'unplaced',
        stockFilter: 'all',
        sceneLibraryCollapsed: false,
        trayCollapsed: false
    };

    const $ = (selector, root = document) => root.querySelector(selector);
    const getInventory = () => Array.isArray(window.inventory) ? window.inventory : (typeof inventory !== 'undefined' && Array.isArray(inventory) ? inventory : []);
    const idString = value => String(value);
    const uid = prefix => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    function safeText(value) {
        return value == null ? '' : String(value);
    }

    function currentRoom() {
        return state.rooms.find(room => room.id === state.activeRoomId) || null;
    }

    function currentMarker() {
        const room = currentRoom();
        return room && room.markers.find(marker => marker.id === state.selectedMarkerId) || null;
    }

    function normalizeMarkerTags(value) {
        if (!Array.isArray(value)) return [];
        const ids = new Set();
        return value.flatMap(tag => {
            if (!tag || typeof tag.text !== 'string' || !tag.text.trim()) return [];
            let id = safeText(tag.id || uid('tag'));
            if (ids.has(id)) id = uid('tag');
            ids.add(id);
            return [{ id, text: tag.text.trim().slice(0, 120) }];
        });
    }

    function normalizeRooms(value) {
        if (!Array.isArray(value)) return [];
        return value.map((raw, roomIndex) => ({
            id: safeText(raw.id || uid('room')),
            name: safeText(raw.name || `储物间 ${roomIndex + 1}`),
            image: typeof raw.image === 'string' ? raw.image : '',
            thumbnail: typeof raw.thumbnail === 'string' ? raw.thumbnail : '',
            createdAt: Number(raw.createdAt) || Date.now(),
            updatedAt: Number(raw.updatedAt) || Date.now(),
            markers: Array.isArray(raw.markers) ? raw.markers.map((marker, markerIndex) => ({
                id: safeText(marker.id || uid('marker')),
                name: safeText(marker.name || `位置 ${markerIndex + 1}`),
                tags: normalizeMarkerTags(marker.tags),
                x: Math.min(100, Math.max(0, Number(marker.x) || 50)),
                y: Math.min(100, Math.max(0, Number(marker.y) || 50)),
                itemIds: Array.isArray(marker.itemIds) ? [...new Set(marker.itemIds.map(idString))] : [],
                itemStock: Object.fromEntries((Array.isArray(marker.itemIds) ? marker.itemIds : []).filter(id => Array.isArray(marker.itemStock?.[idString(id)])).map(id => [idString(id), normalizeStock(marker.itemStock[idString(id)])])),
                itemSizes: Object.fromEntries((Array.isArray(marker.itemIds) ? marker.itemIds : []).map(id => [idString(id), Array.isArray(marker.itemSizes?.[idString(id)]) && marker.itemSizes[idString(id)].length ? [...new Set(marker.itemSizes[idString(id)].filter(s => typeof s === 'string'))] : null]))
            })) : []
        }));
    }

    function buildShell() {
        const content = $('.layout-content');
        const filter = content && $('.filter-sticky', content);
        if (!content || !filter || $('#storageRoomMode')) return;

        const modeBar = document.createElement('nav');
        modeBar.className = 'workspace-mode-bar';
        modeBar.setAttribute('aria-label', '工作区模式');
        modeBar.innerHTML = `
            <button class="workspace-mode-btn active" type="button" data-workspace-mode="inventory">📦 物品库</button>
            <button class="workspace-mode-btn" type="button" data-workspace-mode="storage">🗺️ 储物间</button>`;
        content.insertBefore(modeBar, filter);
        const syncTabsHeight = () => content.style.setProperty('--workspace-tabs-height', `${modeBar.offsetHeight}px`);
        syncTabsHeight();
        if ('ResizeObserver' in window) new ResizeObserver(syncTabsHeight).observe(modeBar);

        const section = document.createElement('section');
        section.id = 'storageRoomMode';
        section.className = 'storage-room-mode';
        section.hidden = true;
        section.innerHTML = `
            <div class="storage-toolbar">
                <select class="storage-room-select" id="storageRoomSelect" aria-label="选择储物间"></select>
                <button class="storage-icon-btn" id="storageNewRoom" type="button" title="新建储物间">＋</button>
                <button class="storage-icon-btn" id="storageRenameRoom" type="button" title="重命名">✎</button>
                <button class="storage-icon-btn" id="storageDeleteRoom" type="button" title="删除当前储物间">🗑️</button>
                <div class="storage-mode-segment" role="group" aria-label="储物间操作模式">
                    <button class="storage-btn active" type="button" data-storage-interaction="browse">👁 浏览</button>
                    <button class="storage-btn" type="button" data-storage-interaction="edit">📍 编辑位置</button>
                </div>
                <button class="storage-btn primary" id="storageChangeScene" type="button">🖼️ 上传场景</button>
                <button class="storage-btn" id="storageAddMarker" type="button" aria-pressed="false" hidden>📍 添加位置</button>
                <input id="storageSceneFile" type="file" accept="image/*" hidden>
            </div>
            <div class="storage-scene-library">
                <div class="storage-scene-library-head">
                    <strong>场景导航</strong>
                    <span>点击照片快速切换储物间</span>
                    <button class="storage-collapse-btn" id="storageSceneLibraryToggle" type="button" aria-controls="storageSceneStrip" aria-expanded="true">收起⌃</button>
                </div>
                <div class="storage-scene-strip" id="storageSceneStrip"></div>
            </div>
            <div class="storage-workspace">
                <div class="storage-canvas-card">
                    <div class="storage-canvas-head">
                        <strong id="storageSceneTitle">尚未创建储物间</strong>
                        <span class="storage-hint" id="storageSceneHint">先新建储物间并上传场景照片</span>
                    </div>
                    <div class="storage-scene-stage" id="storageSceneStage"></div>
                </div>
                <aside class="storage-location-drawer" id="storageLocationDrawer" aria-label="位置内容">
                    <div class="storage-drawer-head">
                        <strong id="storageDrawerTitle">位置详情</strong>
                        <button class="storage-icon-btn storage-drawer-close" id="storageDrawerClose" type="button" aria-label="关闭位置详情">×</button>
                    </div>
                    <div class="storage-drawer-body" id="storageDrawerBody"></div>
                </aside>
            </div>
            <div class="storage-unplaced-section">
                <div class="storage-tray-head">
                    <strong><span id="storageTrayLabel">待放置物品</span> <span class="storage-tray-count" id="storageTrayCount"></span></strong>
                    <button class="storage-collapse-btn" id="storageTrayToggle" type="button" aria-controls="storageUnplacedTray" aria-expanded="true">收起⌃</button>
                    <select id="storageTrayScope" class="storage-tray-search" aria-label="物品放置状态"><option value="unplaced">待放置物品</option><option value="placed">已放置 · 添加其他位置</option></select>
                    <select id="storageStockFilter" class="storage-tray-search" aria-label="库存状态筛选"><option value="all">全新 + 在用</option><option value="new">仅全新</option><option value="used">仅在用</option></select>
                    <span class="storage-hint" id="storageTrayHint">拖到标记点放置；单击物品查看大图</span>
                    <input class="storage-tray-search" id="storageTraySearch" type="search" placeholder="搜索待放置物品…">
                </div>
                <div class="storage-unplaced-tray" id="storageUnplacedTray"></div>
            </div>
            <div class="storage-toast" id="storageToast" role="status" aria-live="polite"></div>
            <dialog class="storage-name-dialog" id="storageNameDialog">
                <form class="storage-name-form" id="storageNameForm">
                    <strong id="storageNameTitle">储物间名称</strong>
                    <input class="storage-marker-name-input" id="storageNameInput" maxlength="30" autocomplete="off" required>
                    <div class="storage-name-actions">
                        <button class="storage-btn" id="storageNameCancel" type="button">取消</button>
                        <button class="storage-btn primary" type="submit">确定</button>
                    </div>
                </form>
            </dialog>
            <dialog class="storage-name-dialog" id="storageLocationsDialog" aria-labelledby="storageLocationsTitle">
                <div class="storage-name-form">
                    <div class="storage-drawer-head"><strong id="storageLocationsTitle">物品存放位置</strong><button type="button" class="storage-icon-btn" id="storageLocationsClose" aria-label="关闭位置列表">×</button></div>
                    <div id="storageLocationsList" class="storage-locations-list"></div>
                </div>
            </dialog>`;
        // Keep tracking feedback visible in either workspace.
        document.body.append(section.querySelector('#storageToast'));
        content.appendChild(section);
    }

    function bindShell() {
        document.addEventListener('click', event => {
            const workspaceButton = event.target.closest('[data-workspace-mode]');
            if (workspaceButton) setWorkspaceMode(workspaceButton.dataset.workspaceMode);

            const interactionButton = event.target.closest('[data-storage-interaction]');
            if (interactionButton) setInteraction(interactionButton.dataset.storageInteraction);
        });

        $('#storageRoomSelect').addEventListener('change', event => {
            activateRoom(event.target.value || null);
        });
        $('#storageNewRoom').addEventListener('click', createRoom);
        $('#storageRenameRoom').addEventListener('click', renameRoom);
        $('#storageDeleteRoom').addEventListener('click', deleteRoom);
        $('#storageChangeScene').addEventListener('click', async () => {
            if (!currentRoom()) await createRoom();
            if (currentRoom()) $('#storageSceneFile').click();
        });
        $('#storageSceneFile').addEventListener('change', uploadScene);
        $('#storageDrawerClose').addEventListener('click', closeDrawer);
        $('#storageAddMarker').addEventListener('click', () => { state.addingMarker=!state.addingMarker; syncInteractionButtons(); });
        $('#storageLocationsClose').addEventListener('click', () => $('#storageLocationsDialog').close());
        $('#storageSceneLibraryToggle').addEventListener('click', () => {
            state.sceneLibraryCollapsed = !state.sceneLibraryCollapsed;
            applyCollapseState(true);
        });
        $('#storageTrayToggle').addEventListener('click', () => {
            state.trayCollapsed = !state.trayCollapsed;
            applyCollapseState(true);
        });
        $('#storageTraySearch').addEventListener('input', event => {
            state.trayQuery = event.target.value.trim().toLowerCase();
            renderTray();
        });
        $('#storageTrayScope').addEventListener('change', event => {
            state.trayScope = event.target.value;
            state.selectedItemId = null;
            renderTray();
        });
        $('#storageStockFilter').addEventListener('change', event => { state.stockFilter=event.target.value; renderTray(); });
        window.addEventListener('resize', schedulePopoverPosition, {passive:true});
        document.addEventListener('scroll', schedulePopoverPosition, {capture:true, passive:true});
        if (typeof window.bindHorizontalWheel === 'function') window.bindHorizontalWheel($('#storageUnplacedTray'));
    }

    async function initStorageRoomMode() {
        if (state.initialized) return;
        buildShell();
        bindShell();
        try {
            state.rooms = normalizeRooms(await localforage.getItem(ROOM_KEY));
        } catch (error) {
            console.error('读取储物间数据失败', error);
            state.rooms = [];
        }
        state.activeRoomId = state.rooms[0] ? state.rooms[0].id : null;
        try {
            const collapse = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}');
            state.sceneLibraryCollapsed = collapse.sceneLibrary === true;
            state.trayCollapsed = collapse.tray === true;
        } catch (_) {}
        if (cleanDanglingItems()) await saveRooms(true);
        state.initialized = true;
        applyCollapseState(false);
        setWorkspaceMode(localStorage.getItem(MODE_KEY) === 'storage' ? 'storage' : 'inventory', false);
    }

    function applyCollapseState(persist) {
        const library = $('.storage-scene-library');
        const traySection = $('.storage-unplaced-section');
        const libraryButton = $('#storageSceneLibraryToggle');
        const trayButton = $('#storageTrayToggle');
        library?.classList.toggle('is-collapsed', state.sceneLibraryCollapsed);
        traySection?.classList.toggle('is-collapsed', state.trayCollapsed);
        if (libraryButton) {
            libraryButton.textContent = state.sceneLibraryCollapsed ? '展开⌄' : '收起⌃';
            libraryButton.setAttribute('aria-expanded', String(!state.sceneLibraryCollapsed));
        }
        if (trayButton) {
            trayButton.textContent = state.trayCollapsed ? '展开⌄' : '收起⌃';
            trayButton.setAttribute('aria-expanded', String(!state.trayCollapsed));
        }
        if (persist) {
            localStorage.setItem(COLLAPSE_KEY, JSON.stringify({
                sceneLibrary: state.sceneLibraryCollapsed,
                tray: state.trayCollapsed
            }));
        }
    }

    function setWorkspaceMode(mode, persist = true) {
        const storage = mode === 'storage';
        const content = $('.layout-content');
        const section = $('#storageRoomMode');
        if (!content || !section) return;
        content.classList.toggle('storage-mode-active', storage);
        section.hidden = !storage;
        document.querySelectorAll('[data-workspace-mode]').forEach(button => {
            const active = button.dataset.workspaceMode === mode;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });
        if (persist) localStorage.setItem(MODE_KEY, mode);
        if (storage) {
            if (!state.rendered || state.dirty) renderStorageRoom();
            requestAnimationFrame(() => $('#storageRoomSelect')?.focus({ preventScroll: true }));
        } else {
            closeDrawer();
        }
    }

    function setInteraction(mode) {
        state.interaction = mode === 'edit' ? 'edit' : 'browse';
        state.addingMarker = false;
        state.selectedItemId = null;
        syncInteractionButtons();
        renderDrawer();
    }

    function syncInteractionButtons() {
        document.querySelectorAll('[data-storage-interaction]').forEach(button => {
            const active = button.dataset.storageInteraction === state.interaction;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });
        const room = currentRoom();
        const addButton=$('#storageAddMarker');
        addButton.hidden=state.interaction!=='edit';
        addButton.disabled=!room?.image;
        addButton.setAttribute('aria-pressed',String(state.addingMarker));
        addButton.classList.toggle('active',state.addingMarker);
        addButton.textContent=state.addingMarker?'✖ 取消添加':'📍 添加位置';
        $('#storageSceneStage')?.classList.toggle('is-adding-marker',state.addingMarker);
        $('#storageSceneHint').textContent = state.interaction === 'edit'
            ? (room?.image ? (state.addingMarker?'点击照片放置新标记；拖动仍可浏览':'拖动画面浏览；拖动标记调整位置；点“添加位置”落点') : '上传场景照片后即可添加位置')
            : '拖动画面 · 按钮或双指缩放 · 双击放大 · 点击标记查看物品';
        $('#storageTrayHint').textContent = state.interaction === 'edit'
            ? '拖到标记点放置；触屏长按后拖动，单击查看大图'
            : '单击物品查看大图；切换编辑后可拖放';
        document.querySelectorAll('.storage-tray-card').forEach(card => { card.draggable = state.interaction === 'edit'; });
    }

    async function createRoom() {
        const proposed = await askRoomName('新建储物间', `储物间 ${state.rooms.length + 1}`);
        if (proposed == null) return;
        const name = proposed.trim() || `储物间 ${state.rooms.length + 1}`;
        const room = { id: uid('room'), name, image: '', thumbnail: '', markers: [], createdAt: Date.now(), updatedAt: Date.now() };
        state.rooms.push(room);
        state.activeRoomId = room.id;
        state.selectedMarkerId = null;
        state.selectedItemId = null;
        await saveRooms(true);
        renderStorageRoom();
        showToast(`已创建「${name}」`);
        return room;
    }

    async function renameRoom() {
        const room = currentRoom();
        if (!room) return showToast('请先新建储物间');
        const proposed = await askRoomName('重命名储物间', room.name);
        if (proposed == null || !proposed.trim()) return;
        room.name = proposed.trim();
        room.updatedAt = Date.now();
        saveRooms(true);
        renderStorageRoom();
    }

    function askRoomName(title, value, maxLength = 30) {
        const dialog = $('#storageNameDialog');
        const form = $('#storageNameForm');
        const input = $('#storageNameInput');
        $('#storageNameTitle').textContent = title;
        input.value = value;
        input.maxLength = maxLength;
        return new Promise(resolve => {
            const finish = result => {
                form.removeEventListener('submit', submit);
                $('#storageNameCancel').removeEventListener('click', cancel);
                dialog.removeEventListener('cancel', cancel);
                if (dialog.open) dialog.close();
                resolve(result);
            };
            const submit = event => {
                event.preventDefault();
                if (input.reportValidity() && input.value.trim()) finish(input.value.trim());
            };
            const cancel = event => {
                event.preventDefault();
                finish(null);
            };
            form.addEventListener('submit', submit);
            $('#storageNameCancel').addEventListener('click', cancel);
            dialog.addEventListener('cancel', cancel);
            dialog.showModal();
            requestAnimationFrame(() => input.select());
        });
    }

    function deleteRoom() {
        const room = currentRoom();
        if (!room) return;
        if (!window.confirm(`确定删除「${room.name}」吗？场景图和位置标记也会删除，物品本身不会丢失。`)) return;
        state.rooms = state.rooms.filter(item => item.id !== room.id);
        state.activeRoomId = state.rooms[0] ? state.rooms[0].id : null;
        state.selectedMarkerId = null;
        state.selectedItemId = null;
        saveRooms(true);
        renderStorageRoom();
        showToast('储物间已删除，物品仍保留在物品库');
    }

    async function uploadScene(event) {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        const room = currentRoom();
        if (!room) return;
        showToast('正在压缩场景照片…');
        try {
            const scene = await compressScene(file);
            room.image = scene.image;
            room.thumbnail = scene.thumbnail;
            room.updatedAt = Date.now();
            state.zoom = 1;
            await saveRooms(true);
            renderStorageRoom();
            showToast('场景照片已保存');
        } catch (error) {
            console.error('场景照片处理失败', error);
            window.alert(`场景照片处理失败：${error.message}`);
        }
    }

    function compressScene(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('无法读取图片'));
            reader.onload = () => {
                const image = new Image();
                image.onerror = () => reject(new Error('图片格式不受支持'));
                image.onload = () => {
                    const makeVariant = (maxEdge, quality) => {
                        const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
                        const canvas = document.createElement('canvas');
                        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
                        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
                        const context = canvas.getContext('2d', { alpha: false });
                        context.imageSmoothingEnabled = true;
                        context.imageSmoothingQuality = 'high';
                        context.drawImage(image, 0, 0, canvas.width, canvas.height);
                        return canvas.toDataURL('image/webp', quality);
                    };
                    resolve({
                        image: makeVariant(MAX_SCENE_EDGE, .74),
                        thumbnail: makeVariant(320, .62)
                    });
                };
                image.src = reader.result;
            };
            reader.readAsDataURL(file);
        });
    }

    function renderStorageRoom() {
        if (!state.initialized || !$('#storageRoomMode')) return;
        renderRoomSelect();
        renderSceneStrip();
        renderScene();
        renderDrawer();
        renderTray();
        $('#storageRenameRoom').disabled = !currentRoom();
        $('#storageDeleteRoom').disabled = !currentRoom();
        $('#storageChangeScene').textContent = currentRoom()?.image ? '🖼️ 更换场景' : '🖼️ 上传场景';
        syncInteractionButtons();
        applyCollapseState(false);
        state.rendered = true;
        state.dirty = false;
    }

    function renderRoomSelect() {
        const select = $('#storageRoomSelect');
        select.replaceChildren();
        if (!state.rooms.length) {
            select.append(new Option('尚无储物间', ''));
            select.disabled = true;
            return;
        }
        select.disabled = false;
        state.rooms.forEach(room => select.append(new Option(room.name, room.id, false, room.id === state.activeRoomId)));
    }

    function activateRoom(roomId) {
        state.activeRoomId = roomId;
        state.selectedMarkerId = null;
        state.selectedItemId = null;
        state.trackingMarkerId = null;
        state.trackingItemId = null;
        state.trackingPulse = false;
        state.zoom = 1;
        renderStorageRoom();
    }

    function renderSceneStrip() {
        const strip = $('#storageSceneStrip');
        strip.replaceChildren();
        const fragment = document.createDocumentFragment();
        state.rooms.forEach(room => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = `storage-scene-thumb${room.id === state.activeRoomId ? ' active' : ''}`;
            card.setAttribute('aria-label', `切换到${room.name}`);
            card.title = `${room.name} · ${room.markers.length}个位置`;
            if (room.thumbnail || room.image) {
                const image = document.createElement('img');
                image.src = room.thumbnail || room.image;
                image.alt = '';
                image.loading = 'lazy';
                image.decoding = 'async';
                card.append(image);
            } else {
                const placeholder = document.createElement('span');
                placeholder.className = 'storage-scene-thumb-placeholder';
                placeholder.textContent = '🏠';
                card.append(placeholder);
            }
            const caption = document.createElement('span');
            caption.className = 'storage-scene-thumb-caption';
            const name = document.createElement('b');
            name.textContent = room.name;
            const count = document.createElement('small');
            count.textContent = `${room.markers.length}个位置`;
            caption.append(name, count);
            card.append(caption);
            card.addEventListener('click', () => activateRoom(room.id));
            fragment.append(card);
        });
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'storage-scene-thumb storage-scene-thumb-add';
        add.innerHTML = '<span>＋</span><b>添加新场景</b>';
        add.addEventListener('click', async () => {
            const room = await createRoom();
            if (room) $('#storageSceneFile').click();
        });
        fragment.append(add);
        strip.append(fragment);
    }

    function renderScene() {
        viewportController?.abort();
        popoverResizeObserver?.disconnect();
        activePopoverWrap = null;
        const stage = $('#storageSceneStage');
        const room = currentRoom();
        if (state.viewportRoomId !== room?.id) {
            state.zoom=1;state.panX=0;state.panY=0;state.addingMarker=false;
            state.viewportRoomId=room?.id || null;
        }
        $('#storageSceneTitle').textContent = room ? `🗺️ ${room.name}` : '尚未创建储物间';
        $('#storageSceneHint').textContent = state.interaction === 'edit'
            ? (room?.image ? '点击照片空白处添加标记；拖动标记可调整位置' : '上传场景照片后即可添加位置')
            : '悬停或点击标记查看物品';
        stage.replaceChildren();

        if (!room || !room.image) {
            const empty = document.createElement('div');
            empty.className = 'storage-empty-scene';
            empty.innerHTML = `<div class="storage-empty-icon">🏠</div><strong>${room ? '上传一张储物间场景照片' : '先创建你的第一个储物间'}</strong><p>照片只会压缩保存一次；物品卡片通过标记点关联，不复制原图。</p>`;
            const action = document.createElement('button');
            action.type = 'button';
            action.className = 'storage-btn primary';
            action.textContent = room ? '🖼️ 选择场景照片' : '＋ 新建储物间';
            action.addEventListener('click', room ? () => $('#storageSceneFile').click() : createRoom);
            empty.append(action);
            stage.append(empty);
            return;
        }

        const frame = document.createElement('div');
        frame.className = 'storage-scene-frame';
        frame.id = 'storageSceneFrame';
        const image = document.createElement('img');
        image.className = 'storage-scene-image';
        image.alt = `${room.name}场景`;
        image.draggable = false;
        image.src = room.image;
        const layer = document.createElement('div');
        layer.className = 'storage-marker-layer';
        layer.id = 'storageMarkerLayer';
        frame.append(image);
        stage.append(frame, layer);
        room.markers.forEach((marker, index) => layer.append(buildMarker(marker, index)));
        for (const side of ['left', 'right']) {
            const edge = document.createElement('div');
            edge.className = `storage-scroll-edge storage-scroll-edge-${side}`;
            edge.setAttribute('aria-hidden', 'true');
            // A stationary tap still reaches a marker under the scroll strip.
            edge.addEventListener('click', event => {
                const marker = sceneMarkerAt(event.clientX, event.clientY);
                if (marker) selectOrAssignMarker(marker.dataset.markerId);
            });
            stage.append(edge);
        }
        image.addEventListener('load', applySceneViewport);
        if ('ResizeObserver' in window) {
            popoverResizeObserver = new ResizeObserver(applySceneViewport);
            popoverResizeObserver.observe(stage);
            popoverResizeObserver.observe(frame);
        }
        bindSceneViewport(stage);

        const zoom = document.createElement('div');
        zoom.className = 'storage-zoom-controls';
        zoom.innerHTML = '<button type="button" data-zoom="out" aria-label="缩小">−</button><span id="storageZoomLevel" aria-live="polite">100%</span><button type="button" data-zoom="in" aria-label="放大">＋</button><button type="button" data-zoom="reset" class="storage-fit-btn" aria-label="适应画框并居中">⛶ 适应画框</button>';
        zoom.addEventListener('click', event => {
            const action = event.target.closest('[data-zoom]')?.dataset.zoom;
            if (!action) return;
            if (action === 'in') zoomSceneAt(state.zoom*1.25);
            if (action === 'out') zoomSceneAt(state.zoom/1.25);
            if (action === 'reset') {state.zoom=1;state.panX=0;state.panY=0;applySceneViewport();}
        });
        stage.append(zoom);
        requestAnimationFrame(applySceneViewport);
    }

    function clampScenePan(value, imageSize, stageSize, zoom) {
        const limit=Math.max(0,(imageSize*zoom-stageSize)/2);
        return Math.max(-limit,Math.min(limit,value));
    }

    function applySceneViewport() {
        const frame=$('#storageSceneFrame'),stage=$('#storageSceneStage');
        if(!frame||!stage)return;
        const width=frame.offsetWidth,height=frame.offsetHeight;
        const stageWidth=stage.clientWidth,stageHeight=stage.clientHeight;
        // Rendering a hidden workspace must not reset its current pan.
        if (!width || !height || !stageWidth || !stageHeight) return;
        state.panX=clampScenePan(state.panX,width,stageWidth,state.zoom);
        state.panY=clampScenePan(state.panY,height,stageHeight,state.zoom);
        frame.style.transform=`translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
        // Match the transformed photo's bounds without scaling the overlay's controls.
        const layer=$('#storageMarkerLayer');
        if (layer) {
            layer.style.width=`${width*state.zoom}px`;
            layer.style.height=`${height*state.zoom}px`;
            layer.style.translate=`${state.panX}px ${state.panY}px`;
        }
        const level=$('#storageZoomLevel');if(level)level.textContent=`${Math.round(state.zoom*100)}%`;
        const out=$('[data-zoom="out"]',stage),inside=$('[data-zoom="in"]',stage);
        if(out)out.disabled=state.zoom<=1;if(inside)inside.disabled=state.zoom>=5;
        schedulePopoverPosition();
    }

    function zoomSceneAt(zoom, clientX, clientY) {
        const stage=$('#storageSceneStage');if(!stage)return;
        const rect=stage.getBoundingClientRect(),next=Math.max(1,Math.min(5,zoom));
        const x=(clientX??(rect.left+rect.width/2))-(rect.left+rect.width/2);
        const y=(clientY??(rect.top+rect.height/2))-(rect.top+rect.height/2);
        const ratio=next/state.zoom;
        state.panX=x-(x-state.panX)*ratio;state.panY=y-(y-state.panY)*ratio;
        state.zoom=next;applySceneViewport();
    }

    function bindSceneViewport(stage) {
        viewportController=new AbortController();const signal=viewportController.signal;
        const pointers=new Map();let gesture=null,moved=false,lastTap=null,lastAdded=0;
        const center=()=>{const points=[...pointers.values()];return {x:points.reduce((s,p)=>s+p.x,0)/points.length,y:points.reduce((s,p)=>s+p.y,0)/points.length};};
        const distance=()=>{const p=[...pointers.values()];return p.length>1?Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y):0;};
        const begin=()=>{const c=center();gesture={...c,panX:state.panX,panY:state.panY,zoom:state.zoom,distance:distance()};};
        stage.addEventListener('pointerdown',event=>{
            if (event.pointerType !== 'mouse') closeScenePopover();
            if (event.target.closest('.storage-scroll-edge')) return;
            if(event.button!==0 || event.target.closest('button, input, select, .storage-marker-wrap, .storage-zoom-controls'))return;
            if(!$('#storageSceneFrame'))return;
            if(!pointers.size)moved=false;
            pointers.set(event.pointerId,{x:event.clientX,y:event.clientY,onImage:!!event.target.closest('#storageSceneFrame')});
            stage.setPointerCapture(event.pointerId);if(pointers.size>1)moved=true;begin();
        },{signal});
        stage.addEventListener('pointermove',event=>{
            const pointer=pointers.get(event.pointerId);if(!pointer||!gesture)return;
            pointer.x=event.clientX;pointer.y=event.clientY;
            const c=center(),dx=c.x-gesture.x,dy=c.y-gesture.y;
            if(Math.hypot(dx,dy)>5||pointers.size>1)moved=true;
            if(!moved)return;
            event.preventDefault();stage.classList.add('is-panning');
            state.panX=gesture.panX;state.panY=gesture.panY;state.zoom=gesture.zoom;
            if(pointers.size>1&&gesture.distance>0)zoomSceneAt(gesture.zoom*distance()/gesture.distance,gesture.x,gesture.y);
            state.panX+=dx;state.panY+=dy;applySceneViewport();
        },{signal});
        const finish=event=>{
            const pointer=pointers.get(event.pointerId);if(!pointer)return;
            const tap=!moved&&pointers.size===1&&event.type==='pointerup';
            pointers.delete(event.pointerId);if(stage.hasPointerCapture(event.pointerId))stage.releasePointerCapture(event.pointerId);
            if(pointers.size)begin();else {gesture=null;stage.classList.remove('is-panning');}
            if(tap&&pointer.onImage&&state.addingMarker){lastAdded=Date.now();lastTap=null;addMarkerFromScene(event);}
            else if(tap&&event.pointerType!=='mouse'){
                if(lastTap&&Date.now()-lastTap.time<330&&Math.hypot(event.clientX-lastTap.x,event.clientY-lastTap.y)<30){zoomSceneAt(state.zoom>1?1:2.5,event.clientX,event.clientY);lastTap=null;}
                else lastTap={time:Date.now(),x:event.clientX,y:event.clientY};
            }
        };
        stage.addEventListener('pointerup',finish,{signal});stage.addEventListener('pointercancel',finish,{signal});stage.addEventListener('lostpointercapture',finish,{signal});
        stage.addEventListener('dblclick',event=>{
            if(event.target.closest('button,.storage-marker-wrap,.storage-zoom-controls')||Date.now()-lastAdded<500)return;
            event.preventDefault();zoomSceneAt(state.zoom>1?1:2.5,event.clientX,event.clientY);
        },{signal});
        // 不拦截滚轮：照片区域也允许正常滚动页面，缩放使用按钮或触屏手势。
    }

    function closeScenePopover() {
        activePopoverWrap?.classList.remove('is-popover-open');
        activePopoverWrap = null;
    }

    function sceneMarkerAt(x, y) {
        const top = document.elementFromPoint(x, y);
        if (!top?.matches('.storage-scroll-edge')) return top?.closest('.storage-marker');
        const stage = top.parentElement;
        return document.elementsFromPoint(x, y)
            .find(element => element.matches('.storage-marker') && stage.contains(element));
    }

    function buildMarker(marker, index) {
        const wrap = document.createElement('div');
        wrap.className = `storage-marker-wrap${state.trackingPulse && marker.id === state.trackingMarkerId ? ' is-tracking' : ''}`;
        wrap.dataset.markerId = marker.id;
        wrap.style.left = `${marker.x}%`;
        wrap.style.top = `${marker.y}%`;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `storage-marker${marker.id === state.selectedMarkerId ? ' selected' : ''}`;
        button.dataset.markerId = marker.id;
        const summary = markerQuantitySummary(marker);
        button.setAttribute('aria-label', `${marker.name}，${summary.label}`);
        button.title = `${marker.name} · ${summary.label}`;
        button.innerHTML = `<span>${summary.badge}</span>`;
        button.addEventListener('click', event => {
            event.stopPropagation();
            selectOrAssignMarker(marker.id);
        });
        button.addEventListener('dragover', event => {
            if (state.interaction !== 'edit') return;
            event.preventDefault();
            button.classList.add('drag-over');
        });
        button.addEventListener('dragleave', () => button.classList.remove('drag-over'));
        button.addEventListener('drop', event => {
            event.preventDefault();
            button.classList.remove('drag-over');
            const itemId = event.dataTransfer.getData('text/plain');
            if (itemId) assignItemToMarker(itemId, marker.id);
        });
        bindMarkerMove(button, marker, wrap);
        wrap.append(button, buildPopover(marker));
        let closeTimer = 0;
        const position = event => {
            if (event.pointerType !== 'mouse' || event.buttons) return;
            window.clearTimeout(closeTimer);
            if (activePopoverWrap !== wrap) activePopoverWrap?.classList.remove('is-popover-open');
            activePopoverWrap = wrap;
            wrap.classList.add('is-popover-open');
            positionStoragePopover(wrap);
        };
        wrap.addEventListener('pointerenter', position);
        const closeLater = event => {
            if (event.pointerType !== 'mouse') return;
            window.clearTimeout(closeTimer);
            closeTimer = window.setTimeout(() => {
                wrap.classList.remove('is-popover-open');
                if (activePopoverWrap === wrap) activePopoverWrap = null;
            }, 200);
        };
        wrap.addEventListener('pointerleave', closeLater);
        return wrap;
    }

    function fitPopover(anchor, bounds, width, height) {
        const gap = 8;
        const centerX = (anchor.left + anchor.right) / 2;
        const centerY = (anchor.top + anchor.bottom) / 2;
        const candidates = [
            {x:centerX-width/2, y:anchor.top-gap-height, side:'above'},
            {x:centerX-width/2, y:anchor.bottom+gap, side:'below'},
            {x:anchor.right+gap, y:centerY-height/2, side:'right'},
            {x:anchor.left-gap-width, y:centerY-height/2, side:'left'}
        ];
        const clamp = point => ({...point,
            x:Math.max(bounds.left,Math.min(bounds.right-width,point.x)),
            y:Math.max(bounds.top,Math.min(bounds.bottom-height,point.y))});
        const overlap = point => Math.max(0,Math.min(point.x+width,anchor.right)-Math.max(point.x,anchor.left)) * Math.max(0,Math.min(point.y+height,anchor.bottom)-Math.max(point.y,anchor.top));
        const fitted = candidates.map(clamp);
        return fitted.find(point => overlap(point) === 0) || fitted.sort((a,b)=>overlap(a)-overlap(b))[0];
    }

    function positionStoragePopover(wrap) {
        const popover = $('.storage-marker-popover',wrap), button = $('.storage-marker',wrap);
        const stage = $('#storageSceneStage');
        if (!popover || !button || !stage || !wrap.isConnected) return;
        const rect = stage.getBoundingClientRect();
        const viewport = window.visualViewport;
        const safeStyle = getComputedStyle(document.documentElement);
        const safeInset = side => parseFloat(safeStyle.getPropertyValue(`--safe-${side}`)) || 0;
        const bounds = {
            left:Math.max(rect.left,(viewport?.offsetLeft || 0)+safeInset('left'))+10,
            top:Math.max(rect.top,(viewport?.offsetTop || 0)+safeInset('top'))+10,
            right:Math.min(rect.right,(viewport?.offsetLeft || 0)+(viewport?.width || window.innerWidth)-safeInset('right'))-10,
            bottom:Math.min(rect.bottom,(viewport?.offsetTop || 0)+(viewport?.height || window.innerHeight)-safeInset('bottom'))-10
        };
        if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) return;
        const anchor = button.getBoundingClientRect();
        if (anchor.right <= rect.left || anchor.left >= rect.right || anchor.bottom <= rect.top || anchor.top >= rect.bottom) {
            if (activePopoverWrap === wrap) closeScenePopover();
            return;
        }
        popover.style.width = `${Math.min(270,bounds.right-bounds.left)}px`;
        popover.style.maxHeight = `${bounds.bottom-bounds.top}px`;
        const box = popover.getBoundingClientRect();
        const point = fitPopover(anchor,bounds,box.width,box.height);
        const origin = wrap.getBoundingClientRect();
        popover.style.left = `${point.x-origin.left}px`;
        popover.style.top = `${point.y-origin.top}px`;
        popover.dataset.side = point.side;
    }

    function schedulePopoverPosition() {
        if (popoverFrame || !activePopoverWrap?.isConnected) return;
        popoverFrame = requestAnimationFrame(() => { popoverFrame=0; if(activePopoverWrap?.isConnected)positionStoragePopover(activePopoverWrap); });
    }

    function buildPopover(marker) {
        const popover = document.createElement('div');
        popover.className = 'storage-marker-popover';
        const title = document.createElement('div');
        title.className = 'storage-popover-title';
        title.textContent = `${marker.name} · ${markerQuantitySummary(marker).label}`;
        popover.append(title);
        marker.itemIds.slice(0, 3).map(findItem).filter(Boolean).forEach(item => {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'storage-popover-row';
            row.title = '🔍 查看物品大图';
            row.addEventListener('click', event => { event.stopPropagation(); openItemDetail(item); });
            row.append(itemVisual(item, 'storage-mini-placeholder'));
            const name = document.createElement('span');
            name.textContent = `${item.name || '未命名物品'} · ${placementSizeLabel(marker, item.id)}`;
            row.append(name);
            popover.append(row);
        });
        const tags = marker.tags || [];
        tags.slice(0, 3).forEach(tag => {
            const label = document.createElement('div');
            label.className = 'storage-text-tag';
            label.textContent = `🏷️ ${tag.text}`;
            popover.append(label);
        });
        if (tags.length > 3) {
            const more = document.createElement('div');
            more.className = 'storage-popover-more';
            more.textContent = `另有 ${tags.length - 3} 个标签，点击标记查看全部`;
            popover.append(more);
        }
        if (!marker.itemIds.length && !tags.length) {
            const empty = document.createElement('div');
            empty.className = 'storage-popover-more';
            empty.textContent = '这里还没有放置物品';
            popover.append(empty);
        } else if (marker.itemIds.length > 3) {
            const more = document.createElement('div');
            more.className = 'storage-popover-more';
            more.textContent = `另有 ${marker.itemIds.length - 3} 种，点击标记查看全部`;
            popover.append(more);
        }
        return popover;
    }

    function addMarkerFromScene(event) {
        if (state.interaction !== 'edit' || !state.addingMarker || event.target.closest('.storage-marker-wrap')) return;
        const room = currentRoom();
        const frame = $('#storageSceneFrame');
        if (!room || !frame) return;
        const rect = frame.getBoundingClientRect();
        const x = Math.min(98, Math.max(2, (event.clientX - rect.left) / rect.width * 100));
        const y = Math.min(98, Math.max(2, (event.clientY - rect.top) / rect.height * 100));
        const marker = { id: uid('marker'), name: `位置 ${room.markers.length + 1}`, x, y, itemIds: [] };
        room.markers.push(marker);
        state.addingMarker=false;
        room.updatedAt = Date.now();
        state.selectedMarkerId = marker.id;
        saveRooms();
        renderStorageRoom();
        openDrawer();
    }

    function bindMarkerMove(button, marker, wrap) {
        let pointerId = null;
        let moved = false;
        let startX = 0;
        let startY = 0;
        button.addEventListener('pointerdown', event => {
            if (state.interaction !== 'edit') return;
            pointerId = event.pointerId;
            moved = false;
            startX = event.clientX;
            startY = event.clientY;
            button.setPointerCapture(pointerId);
        });
        button.addEventListener('pointermove', event => {
            if (pointerId !== event.pointerId || state.interaction !== 'edit') return;
            if (Math.hypot(event.clientX - startX, event.clientY - startY) < 5 && !moved) return;
            moved = true;
            event.preventDefault();
            const frame = $('#storageSceneFrame');
            if (!frame) return;
            const rect = frame.getBoundingClientRect();
            marker.x = Math.min(98, Math.max(2, (event.clientX - rect.left) / rect.width * 100));
            marker.y = Math.min(98, Math.max(2, (event.clientY - rect.top) / rect.height * 100));
            wrap.style.left = `${marker.x}%`;
            wrap.style.top = `${marker.y}%`;
            schedulePopoverPosition();
        });
        const finish = event => {
            if (pointerId !== event.pointerId) return;
            if (moved) {
                currentRoom().updatedAt = Date.now();
                saveRooms();
            }
            pointerId = null;
        };
        button.addEventListener('pointerup', finish);
        button.addEventListener('pointercancel', finish);
    }

    function selectOrAssignMarker(markerId) {
        state.selectedMarkerId = markerId;
        document.querySelectorAll('.storage-marker').forEach(button => button.classList.toggle('selected', button.dataset.markerId === markerId));
        renderDrawer();
        openDrawer({ revealTracked: true });
    }

    function renderDrawer() {
        const body = $('#storageDrawerBody');
        const marker = currentMarker();
        body.replaceChildren();
        if (!marker) {
            $('#storageDrawerTitle').textContent = '位置详情';
            const empty = document.createElement('div');
            empty.className = 'storage-drawer-empty';
            empty.textContent = currentRoom()?.markers.length ? '点击场景中的标记点查看物品' : '切换到“编辑位置”，点“添加位置”后在照片上落点';
            body.append(empty);
            return;
        }
        $('#storageDrawerTitle').textContent = `${marker.name} · ${markerQuantitySummary(marker).label}`;
        if (state.interaction === 'edit') body.append(buildMarkerEditor(marker));
        if (marker.tags?.length) body.append(buildMarkerTags(marker));
        const list = document.createElement('div');
        list.className = 'storage-drawer-list';
        const items = marker.itemIds.map(findItem).filter(Boolean);
        if (!items.length && !marker.tags?.length) {
            const empty = document.createElement('div');
            empty.className = 'storage-drawer-empty';
            empty.textContent = state.interaction === 'edit' ? '将下方物品拖入此标记；触屏请长按物品后拖动。单击物品可查看大图。' : '这个位置目前没有物品';
            list.append(empty);
        }
        items.forEach(item => list.append(buildDrawerItem(item, marker)));
        body.append(list);
    }

    function buildMarkerEditor(marker) {
        const editor = document.createElement('div');
        editor.className = 'storage-marker-edit';
        const label = document.createElement('label');
        label.textContent = '位置名称';
        const row = document.createElement('div');
        row.className = 'storage-marker-edit-row';
        const input = document.createElement('input');
        input.className = 'storage-marker-name-input';
        input.value = marker.name;
        input.maxLength = 30;
        input.addEventListener('change', () => {
            marker.name = input.value.trim() || marker.name;
            currentRoom().updatedAt = Date.now();
            saveRooms(true);
            renderStorageRoom();
        });
        const addTag = document.createElement('button');
        addTag.type = 'button';
        addTag.className = 'storage-icon-btn';
        addTag.title = '添加其他物品标签';
        addTag.setAttribute('aria-label', addTag.title);
        addTag.textContent = '➕';
        addTag.addEventListener('click', () => editMarkerTag(marker));
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'storage-icon-btn';
        remove.title = '删除这个位置';
        remove.textContent = '🗑️';
        remove.addEventListener('click', () => {
            if (!window.confirm(`删除位置「${marker.name}」？仅移除此处关联，其他位置会保留。`)) return;
            const room = currentRoom();
            room.markers = room.markers.filter(item => item.id !== marker.id);
            room.updatedAt = Date.now();
            state.selectedMarkerId = null;
            saveRooms(true);
            renderStorageRoom();
            closeDrawer();
        });
        row.append(input, addTag, remove);
        editor.append(label, row);
        return editor;
    }

    async function editMarkerTag(marker, tag = null) {
        const room = currentRoom();
        if (!room || !room.markers.includes(marker)) return;
        const text = await askRoomName(tag ? '✏️ 编辑物品标签' : '🏷️ 添加物品标签', tag?.text || '', 120);
        if (!text || !state.rooms.includes(room) || !room.markers.includes(marker)) return;
        const tags = marker.tags || [];
        marker.tags = tag ? tags.map(entry => entry.id === tag.id ? { ...entry, text } : entry) : [...tags, { id: uid('tag'), text }];
        await saveMarkerTags(room, marker, tags);
    }

    async function saveMarkerTags(room, marker, previous) {
        room.updatedAt = Date.now();
        try {
            await saveRooms(true);
        } catch (error) {
            marker.tags = previous;
            showToast(`标签保存失败：${error.message}`);
        }
        renderStorageRoom();
    }

    function buildMarkerTags(marker) {
        const section = document.createElement('div');
        section.className = 'storage-marker-tags';
        const title = document.createElement('strong');
        title.textContent = '🏷️ 其他物品';
        section.append(title);
        marker.tags.forEach(tag => {
            const row = document.createElement('div');
            row.className = 'storage-text-tag';
            const text = document.createElement('span');
            text.textContent = tag.text;
            row.append(text);
            if (state.interaction === 'edit') {
                const edit = document.createElement('button');
                edit.type = 'button'; edit.className = 'storage-tag-action'; edit.textContent = '✏️';
                edit.setAttribute('aria-label', `编辑标签：${tag.text}`);
                edit.addEventListener('click', () => editMarkerTag(marker, tag));
                const remove = document.createElement('button');
                remove.type = 'button'; remove.className = 'storage-tag-action'; remove.textContent = '×';
                remove.setAttribute('aria-label', `删除标签：${tag.text}`);
                remove.addEventListener('click', async () => {
                    if (!await appConfirm(`删除标签「${tag.text}」？不会影响库存物品。`)) return;
                    const room = currentRoom();
                    if (!room?.markers.includes(marker)) return;
                    const previous = marker.tags;
                    marker.tags = previous.filter(entry => entry.id !== tag.id);
                    await saveMarkerTags(room, marker, previous);
                });
                row.append(edit, remove);
            }
            section.append(row);
        });
        return section;
    }

    function buildDrawerItem(item, marker) {
        const row = document.createElement('div');
        const tracked = marker.id === state.trackingMarkerId && idString(item.id) === state.trackingItemId;
        row.className = `storage-item-row${tracked ? ' is-tracked-item' : ''}`;
        row.dataset.itemId = idString(item.id);
        const preview = document.createElement('button');
        preview.type = 'button'; preview.className = 'storage-item-preview'; preview.title = '🔍 查看物品大图';
        const quantity = stockTotal(normalizeStock(marker.itemStock?.[idString(item.id)]));
        preview.setAttribute('aria-label', `查看 ${item.name || '物品'} 的大图${quantity > 0 ? `，此处 ${quantity} 件` : ''}`);
        const thumbnail = itemThumbnailWithColor(item, 'storage-row-placeholder');
        if (quantity > 0) {
            const badge = document.createElement('span');
            badge.className = 'storage-item-quantity-badge';
            badge.textContent = String(quantity);
            badge.setAttribute('aria-hidden', 'true');
            thumbnail.append(badge);
        }
        preview.append(thumbnail);
        preview.addEventListener('click', () => openItemDetail(item)); row.append(preview);
        const text = document.createElement('div');
        const name = document.createElement('div');
        name.className = 'storage-item-row-name';
        name.textContent = item.name || '未命名物品';
        const meta = document.createElement('div');
        meta.className = 'storage-item-row-meta';
        meta.textContent = `${item.cat || '未分类'} · ${placementSizeLabel(marker, item.id)}`;
        text.append(name, meta);
        if (state.interaction === 'edit') {
            const editSizes = document.createElement('button');
            editSizes.type = 'button'; editSizes.className = 'storage-btn'; editSizes.textContent = '数量 / 使用 / 移动';
            editSizes.addEventListener('click', event => { event.stopPropagation(); assignItemToMarker(item.id, marker.id, true); });
            text.append(editSizes);
        }
        text.addEventListener('click', () => openItemDetail(item));
        row.append(text);
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'storage-icon-btn';
        if (state.interaction === 'edit') {
            action.title = '移除此处关联（保留其他位置）';
            action.textContent = '↩';
            action.addEventListener('click', () => unassignItem(item.id, marker.id));
        } else {
            action.title = '查看详情';
            action.textContent = '›';
            action.addEventListener('click', () => openItemDetail(item));
        }
        row.append(action);
        return row;
    }

    function renderTray() {
        const tray = $('#storageUnplacedTray');
        if (!tray) return;
        tray.replaceChildren();
        const placed = new Set(state.rooms.flatMap(room => room.markers.flatMap(marker => marker.itemIds.map(idString))));
        const allUnplaced = getInventory().filter(item => remainingStock(item).some(row => row.qty > 0));
        const showPlaced = state.trayScope === 'placed';
        const candidates = (showPlaced ? getInventory().filter(item => placed.has(idString(item.id))) : allUnplaced).filter(item => state.stockFilter === 'all' || (showPlaced ? findItemLocations(item.id).flatMap(({marker})=>marker.itemStock?.[idString(item.id)] || []) : remainingStock(item)).some(row=>row.type===state.stockFilter && row.qty>0));
        const visible = candidates.filter(createItemSearchMatcher(state.trayQuery));
        const total = getInventory().reduce((sum,item) => sum + stockTotal(stockBins(item)), 0);
        const pending = getInventory().reduce((sum,item) => sum + stockTotal(remainingStock(item)), 0);
        $('#storageTrayHint').title = `已定位 ${total-pending} / ${total} 件`;
        $('#storageTrayLabel').textContent = showPlaced ? '已放置 · 数量管理' : '待整理物品';
        $('#storageTrayScope').value = state.trayScope;
        $('#storageTraySearch').placeholder = showPlaced ? '搜索已放置物品…' : '搜索待放置物品…';
        $('#storageTrayCount').textContent = `${candidates.length}种 · 已定位 ${total-pending}/${total}件`;
        $('#storageTrayHint').textContent = state.interaction === 'edit'
            ? (showPlaced ? '拖放分配剩余数量；移动已有数量请点位置内的“数量 / 使用 / 移动”' : '按尺码、全新/在用分配；全部放好后卡片消失')
            : (showPlaced ? '已关联位置的物品；切换编辑可添加其他位置' : '显示仍有数量待整理的物品；带底色表示已放置一部分');
        if (!visible.length) {
            const empty = document.createElement('div');
            empty.className = 'storage-tray-empty';
            empty.textContent = state.trayQuery ? '没有匹配的物品' : (showPlaced ? '还没有已放置物品' : (getInventory().length ? '所有物品都已放好 ✓' : '物品库还是空的'));
            tray.append(empty);
            return;
        }
        const fragment = document.createDocumentFragment();
        visible.forEach(item => fragment.append(buildTrayCard(item)));
        tray.append(fragment);
    }

    function buildTrayCard(item) {
        const remaining = remainingStock(item).filter(row => row.qty > 0);
        const pendingQty = stockTotal(remaining);
        const totalQty = stockTotal(stockBins(item));
        const partial = state.trayScope !== 'placed' && pendingQty > 0 && pendingQty < totalQty;
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `storage-tray-card${idString(item.id) === state.selectedItemId ? ' selected' : ''}`;
        if (partial) card.classList.add('is-partially-placed');
        card.dataset.itemId = idString(item.id);
        card.draggable = state.interaction === 'edit';
        card.append(itemThumbnailWithColor(item, 'storage-card-placeholder'));
        const name = document.createElement('span');
        name.className = 'storage-tray-card-name';
        name.textContent = item.name || '未命名物品';
        card.append(name);
        if (remaining.length && state.trayScope !== 'placed') {
            const pending = document.createElement('span'); pending.className = 'storage-item-row-meta';
            pending.textContent = `待整理：${stockLabel(remaining)}`; card.append(pending);
        }
        const locationCount = findItemLocations(item.id).length;
        if (locationCount) {
            const badge = document.createElement('span');
            badge.className = partial ? 'storage-partial-badge' : 'storage-item-row-meta';
            badge.textContent = partial ? `已放 ${totalQty - pendingQty}/${totalQty} 件` : `已关联 ${locationCount} 个位置`;
            card.append(badge);
        }
        card.title = '🔍 单击查看大图；拖到标记点放置';
        card.addEventListener('click', () => openItemDetail(item));
        card.addEventListener('dragstart', event => {
            if (state.interaction !== 'edit') return event.preventDefault();
            event.dataTransfer.effectAllowed = 'copy';
            event.dataTransfer.setData('text/plain', idString(item.id));
        });
        bindTouchItemDrag(card, item);
        return card;
    }

    function bindTouchItemDrag(card, item) {
        let timer = 0;
        let active = false;
        let ghost = null;
        let pointerId = null;
        let startX = 0, startY = 0, suppressClickUntil = 0;
        card.addEventListener('click', event => {
            if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopImmediatePropagation(); }
        }, true);
        const cleanup = () => {
            window.clearTimeout(timer);
            ghost?.remove();
            ghost = null;
            active = false;
            pointerId = null;
            document.querySelectorAll('.storage-marker.drag-over').forEach(marker => marker.classList.remove('drag-over'));
        };
        card.addEventListener('pointerdown', event => {
            if (event.pointerType === 'mouse' || state.interaction !== 'edit') return;
            pointerId = event.pointerId;
            startX = event.clientX; startY = event.clientY;
            suppressClickUntil = 0;
            timer = window.setTimeout(() => {
                active = true;
                card.setPointerCapture(pointerId);
                ghost = document.createElement('div');
                ghost.className = 'storage-drag-ghost';
                ghost.textContent = item.name || '未命名物品';
                document.body.append(ghost);
                ghost.style.left = `${event.clientX}px`;
                ghost.style.top = `${event.clientY}px`;
                if (navigator.vibrate) navigator.vibrate(18);
            }, 320);
        });
        card.addEventListener('pointermove', event => {
            if (event.pointerId !== pointerId) return;
            if (!active) {
                if (Math.hypot(event.clientX-startX, event.clientY-startY) > 8) {
                    suppressClickUntil = Date.now() + 600;
                    cleanup();
                }
                return;
            }
            event.preventDefault();
            ghost.style.left = `${event.clientX}px`;
            ghost.style.top = `${event.clientY}px`;
            const target = sceneMarkerAt(event.clientX, event.clientY);
            document.querySelectorAll('.storage-marker.drag-over').forEach(marker => marker.classList.toggle('drag-over', marker === target));
        });
        card.addEventListener('pointerup', event => {
            if (event.pointerId !== pointerId) return;
            window.clearTimeout(timer);
            if (active) {
                suppressClickUntil = Date.now() + 600;
                event.preventDefault();
                const marker = sceneMarkerAt(event.clientX, event.clientY);
                if (marker) assignItemToMarker(item.id, marker.dataset.markerId);
            }
            cleanup();
        });
        card.addEventListener('pointercancel', () => { suppressClickUntil = Date.now() + 600; cleanup(); });
        card.addEventListener('lostpointercapture', cleanup);
    }

    function itemVisual(item, placeholderClass) {
        if (item.img) {
            const image = document.createElement('img');
            image.src = item.img;
            image.alt = '';
            image.loading = 'lazy';
            image.decoding = 'async';
            image.draggable = false;
            return image;
        }
        const placeholder = document.createElement('span');
        placeholder.className = placeholderClass;
        placeholder.textContent = '📦';
        placeholder.style.display = 'grid';
        placeholder.style.placeItems = 'center';
        return placeholder;
    }

    function itemThumbnailWithColor(item, placeholderClass) {
        const thumbnail = document.createElement('span');
        thumbnail.className = 'storage-item-thumbnail';
        thumbnail.append(itemVisual(item, placeholderClass));
        const color = typeof item.color === 'string' ? item.color.trim() : '';
        if (/^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(color)) {
            const dot = document.createElement('span');
            dot.className = 'storage-item-color-dot';
            dot.style.backgroundColor = color;
            dot.setAttribute('role', 'img');
            dot.setAttribute('aria-label', `录入颜色 ${color}`);
            thumbnail.append(dot);
        }
        return thumbnail;
    }

    function findItem(itemId) {
        const id = idString(itemId);
        return getInventory().find(item => idString(item.id) === id) || null;
    }

    function itemSizeNames(item) {
        return [...new Set([...Object.keys(item.sizeNew || {}), ...Object.keys(item.sizeUsed || {})])];
    }

    function markerQuantitySummary(marker) {
        const ids = [...new Set(marker.itemIds.map(idString))].filter(id => findItem(id));
        let total = 0, unknown = 0;
        ids.forEach(id => {
            const stock = marker.itemStock?.[id];
            if (Array.isArray(stock)) total += stockTotal(normalizeStock(stock));
            else unknown++;
        });
        return {total, kinds:ids.length, unknown,
            label:`${total}件 · ${ids.length}种${unknown ? `（另有${unknown}种数量待分配）` : ''}`,
            badge:unknown ? (total ? `${total}+` : '?') : String(total)};
    }

    function placementSizeLabel(marker, itemId) {
        if (Array.isArray(marker.itemStock?.[idString(itemId)])) return stockLabel(marker.itemStock[idString(itemId)]) || '尚未分配数量';
        const sizes = marker.itemSizes?.[idString(itemId)];
        return `${Array.isArray(sizes) && sizes.length ? sizes.join('、') : '全部款式'} · 数量待分配`;
    }

    const count = value => Number.isFinite(Number(value)) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(Number(value) || 0))) : 0;
    const stockKey = row => JSON.stringify([row.size, row.type]);
    const stockTotal = rows => rows.reduce((sum,row) => sum + row.qty, 0);
    function normalizeStock(rows) {
        const merged = new Map();
        (Array.isArray(rows) ? rows : []).forEach(raw => {
            if (!raw || !['new','used'].includes(raw.type)) return;
            const row = {size: safeText(raw.size), type:raw.type, qty:count(raw.qty)};
            const key = stockKey(row);
            if (row.qty) merged.set(key, {...row,qty:row.qty + (merged.get(key)?.qty || 0)});
        });
        return [...merged.values()];
    }
    function stockBins(item) {
        const bins = [];
        for (const type of ['new','used']) {
            let left = count(item[type === 'new' ? 'newQty' : 'usedQty']);
            for (const [size,value] of Object.entries(item[type === 'new' ? 'sizeNew' : 'sizeUsed'] || {})) {
                const qty = Math.min(left,count(value));
                if (qty) bins.push({size,type,qty});
                left -= qty;
            }
            if (left) bins.push({size:'',type,qty:left});
        }
        return bins;
    }
    function remainingStock(item, excludeMarker=null) {
        const allocated = new Map();
        findItemLocations(item.id).forEach(({marker}) => {
            if (marker === excludeMarker) return;
            (marker.itemStock?.[idString(item.id)] || []).forEach(row => allocated.set(stockKey(row),(allocated.get(stockKey(row)) || 0)+row.qty));
        });
        return stockBins(item).map(row => ({...row,qty:Math.max(0,row.qty-(allocated.get(stockKey(row)) || 0))}));
    }
    function stockLabel(rows) {
        return rows.filter(row => row.qty > 0).map(row => `${row.size || '无尺码'} · ${row.type === 'new' ? '📦 全新' : '⚡ 在用'} ${row.qty}`).join('；');
    }
    function validateStorageStock(items=getInventory()) {
        for (const item of items) {
            const limits = new Map(stockBins(item).map(row => [stockKey(row),row.qty]));
            const allocated = new Map();
            findItemLocations(item.id).forEach(({marker}) => (marker.itemStock?.[idString(item.id)] || []).forEach(row => allocated.set(stockKey(row),(allocated.get(stockKey(row)) || 0)+row.qty)));
            for (const [key,qty] of allocated) if (qty > (limits.get(key) || 0)) {
                const [size,type] = JSON.parse(key);
                return `「${item.name}」${size || '无尺码'} · ${type === 'new' ? '全新' : '在用'} 已有 ${qty} 件分配到位置。请通过物品库的减号扣减库存，或先在储物间调整分配。`;
            }
        }
        return '';
    }
    function setMarkerStock(marker, itemId, rows) {
        const id = idString(itemId), stock = normalizeStock(rows);
        marker.itemStock = Object.fromEntries([...Object.entries(marker.itemStock || {}).filter(([key]) => key !== id),[id,stock]]);
        if (stock.length && !marker.itemIds.includes(id)) marker.itemIds.push(id);
        if (!stock.length) {
            marker.itemIds = marker.itemIds.filter(key => idString(key) !== id);
            if (marker.itemSizes) delete marker.itemSizes[id];
        }
    }

    function chooseStockDeductionLocation(item, size, type, locations) {
        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.className = 'storage-name-dialog storage-stock-dialog';
            dialog.setAttribute('aria-label', '选择扣减位置');
            const content = document.createElement('div');
            content.className = 'storage-name-form';
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'storage-window-close';
            close.textContent = '×';
            close.setAttribute('aria-label', '取消扣减');
            close.onclick = () => dialog.close();
            const title = document.createElement('strong');
            title.className = 'storage-stock-title';
            title.textContent = `📍 ${item.name || '物品'} · ${size || '无尺码'} · ${type === 'used' ? '⚡ 在用' : '📦 全新'}`;
            title.style.overflowWrap = 'anywhere';
            const hint = document.createElement('small');
            hint.textContent = '没有待整理数量。选择从哪个位置扣减 1 件：';
            const list = document.createElement('div');
            list.className = 'storage-locations-list';
            let selected = null;
            for (const { room, marker, qty } of locations) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'storage-location-choice';
                const label = document.createElement('span');
                label.textContent = `${room.name} › ${marker.name} · 此处 ${qty} 件`;
                button.append(label);
                button.onclick = () => {
                    selected = { room, marker };
                    dialog.close();
                };
                list.append(button);
            }
            content.append(close, title, hint, list);
            dialog.append(content);
            dialog.addEventListener('close', () => { dialog.remove(); resolve(selected); }, { once:true });
            document.body.append(dialog);
            dialog.showModal();
        });
    }

    async function deductStoredInventoryUnit(item, size, type, commitInventory) {
        const id = idString(item.id);
        const key = stockKey({ size: size ?? '', type });
        const locations = findItemLocations(id).flatMap(({room, marker}) => {
            const qty = (marker.itemStock?.[id] || []).find(row => stockKey(row) === key)?.qty || 0;
            return qty > 0 ? [{room, marker, qty}] : [];
        });
        if (remainingStock(item).some(row => stockKey(row) === key && row.qty > 0) || locations.length === 0) {
            await commitInventory();
            return true;
        }
        const picked = locations.length === 1 ? locations[0] : await chooseStockDeductionLocation(item, size, type, locations);
        if (!picked) return false;
        const { room, marker } = picked;
        const rows = marker.itemStock?.[id] || [];
        if (!state.rooms.includes(room) || !room.markers.includes(marker) || !rows.some(row => stockKey(row) === key && row.qty > 0)) {
            throw new Error('该位置的数量已变化，请重新操作。');
        }
        const before = { itemIds: marker.itemIds, itemStock: marker.itemStock, itemSizes: marker.itemSizes && { ...marker.itemSizes }, updatedAt: room.updatedAt };
        setMarkerStock(marker, id, rows.map(row => stockKey(row) === key ? { ...row, qty:row.qty - 1 } : row));
        room.updatedAt = Date.now();
        let wroteRooms = false;
        try {
            await saveRooms(true, false);
            wroteRooms = true;
            await commitInventory();
        } catch (error) {
            marker.itemIds = before.itemIds;
            marker.itemStock = before.itemStock;
            marker.itemSizes = before.itemSizes;
            room.updatedAt = before.updatedAt;
            if (wroteRooms) {
                try { await saveRooms(true, false); }
                catch (restoreError) {
                    console.error(restoreError);
                    throw new Error('未能恢复存放数量，请检查该锚点的记录后再操作。');
                }
            }
            throw error;
        }
        return true;
    }

    function unplacedSizes(item) {
        const locations = findItemLocations(item.id);
        if (locations.some(({marker}) => !Array.isArray(marker.itemSizes?.[idString(item.id)]))) return [];
        const placed = new Set(locations.flatMap(({marker}) => marker.itemSizes[idString(item.id)]));
        return itemSizeNames(item).filter(size => !placed.has(size));
    }

    function choosePlacementStock(item, marker) {
        const dialog=document.createElement('dialog');dialog.className='storage-name-dialog storage-stock-dialog';dialog.setAttribute('aria-label','位置数量管理');
        const form=document.createElement('form');form.className='storage-name-form';
        const close=document.createElement('button');close.type='button';close.className='storage-window-close';close.textContent='×';close.title='关闭（不保存）';close.setAttribute('aria-label','关闭数量窗口，不保存修改');close.onclick=()=>{if(!busy)dialog.close();};form.append(close);
        const title=document.createElement('strong');title.className='storage-stock-title';title.textContent=`📍 ${item.name||'物品'}`;title.style.overflowWrap='anywhere';form.append(title);
        const hint=document.createElement('small');hint.textContent='填写此处实际数量。设为 0 仅取消位置分配，不扣总库存。';form.append(hint);
        const saved=marker.itemStock?.[idString(item.id)]||[];
        const rows=remainingStock(item,marker).map(bin=>{
            const label=document.createElement('label');label.className='storage-stock-row';
            const text=document.createElement('span');text.textContent=`${bin.size||'无尺码'} · ${bin.type==='new'?'📦 全新':'⚡ 在用'}（最多 ${bin.qty}）`;
            const input=document.createElement('input');input.type='number';input.min='0';input.step='1';input.max=String(bin.qty);
            input.value=String(saved.find(row=>stockKey(row)===stockKey(bin))?.qty||0);input.setAttribute('aria-label',text.textContent);
            label.append(text,input);form.append(label);return {bin,input};
        });
        const error=document.createElement('span');error.setAttribute('role','status');form.append(error);
        const button=(label,fn)=>{const b=document.createElement('button');b.type='button';b.className='storage-btn';b.textContent=label;b.onclick=fn;return b;};
        const actions=document.createElement('div');actions.className='storage-name-actions';
        actions.append(button('📥 全部放这里',()=>rows.forEach(({bin,input})=>{input.value=bin.qty;})),button('💾 保存此处数量',()=>perform('save')));form.append(actions);
        const destinations=state.rooms.flatMap(room=>room.markers.filter(point=>point!==marker).map(point=>({room,marker:point})));
        const target=document.createElement('select');target.setAttribute('aria-label','移动目的地');
        const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='📍 选择移动目的地…';target.append(placeholder);
        destinations.forEach((location,index)=>{const option=document.createElement('option');option.value=String(index);option.textContent=`${location.room.name} › ${location.marker.name}`;target.append(option);});
        if(saved.length){
            const help=document.createElement('small');help.textContent='🚚 移动 / ⚡ 转在用：上方填写本次操作数量；原位置剩余数量自动保留。';
            form.append(help,target,button('🚚 移动所填数量到所选位置',()=>perform('move')),button('⚡ 所填全新数量转为在用（仍在此处）',()=>perform('use')));
        }
        let busy=false;
        dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
        async function perform(mode){
            if(busy)return;
            const selected=rows.map(({bin,input})=>({...bin,qty:Number(input.value)}));
            if(selected.some(row=>!Number.isSafeInteger(row.qty)||row.qty<0)){error.textContent='数量必须是非负整数';return;}
            if(mode==='save'&&selected.some((row,index)=>row.qty>rows[index].bin.qty)){error.textContent='分配数量超过可用库存';return;}
            const operation=selected.filter(row=>row.qty>0&&(mode!=='use'||row.type==='new'));
            if(mode!=='save'&&!operation.length){error.textContent='请填写操作数量';return;}
            if(mode!=='save'&&operation.some(row=>row.qty>(saved.find(old=>stockKey(old)===stockKey(row))?.qty||0))){error.textContent='操作数量超过此处已放数量';return;}
            if(mode==='move'&&target.value===''){error.textContent='请先选择目的地';return;}
            const before=JSON.parse(JSON.stringify(state.rooms)),beforeItem=JSON.parse(JSON.stringify(item));
            busy=true;form.querySelectorAll('button').forEach(b=>{b.disabled=true;});
            try{
                if(mode==='save')setMarkerStock(marker,item.id,selected);
                else{
                    const next=saved.map(row=>({...row,qty:row.qty-(operation.find(op=>stockKey(op)===stockKey(row))?.qty||0)}));
                    if(mode==='move'){
                        const dest=destinations[Number(target.value)];
                        setMarkerStock(dest.marker,item.id,[...(dest.marker.itemStock?.[idString(item.id)]||[]),...operation]);dest.room.updatedAt=Date.now();
                    }else{
                        item.sizeNew=item.sizeNew||{};item.sizeUsed=item.sizeUsed||{};
                        operation.forEach(row=>{
                            item.newQty=count(item.newQty)-row.qty;item.usedQty=count(item.usedQty)+row.qty;
                            if(row.size){item.sizeNew[row.size]=count(item.sizeNew[row.size])-row.qty;item.sizeUsed[row.size]=count(item.sizeUsed[row.size])+row.qty;}
                            next.push({...row,type:'used'});
                        });
                    }
                    setMarkerStock(marker,item.id,next);
                }
                const problem=validateStorageStock();if(problem)throw new Error(problem);
                if(mode==='use'){await localforage.setItem('inventory_v7',getInventory());if(typeof window.renderList==='function')window.renderList();}
                await saveRooms(true);if(typeof window.recordUpdateTime==='function')window.recordUpdateTime();
                state.selectedItemId=null;state.selectedMarkerId=marker.id;renderStorageRoom();openDrawer();dialog.close();
                showToast(mode==='use'?'已转在用，总数量不变':mode==='move'?'已移动，总库存不变':'位置数量已保存');
            }catch(err){
                state.rooms=before;Object.assign(item,beforeItem);
                if(mode==='use')await localforage.setItem('inventory_v7',getInventory()).catch(()=>{});
                dialog.close();renderStorageRoom();window.alert(`操作未完成，已恢复原数量：${err.message}`);
            }
        }
        form.onsubmit=e=>{e.preventDefault();perform('save');};
        dialog.append(form);document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove());dialog.showModal();
    }

    async function assignItemToMarker(itemId,markerId,manage=false){
        const marker=currentRoom()?.markers.find(point=>point.id===markerId),item=findItem(itemId);
        if(!marker||!item)return;
        const remaining=remainingStock(item).filter(row=>row.qty>0);
        if(manage || stockTotal(remaining)!==1 || (marker.itemStock?.[idString(itemId)]||[]).length){choosePlacementStock(item,marker);return;}
        const before=JSON.parse(JSON.stringify(state.rooms));
        try{
            setMarkerStock(marker,itemId,remaining);
            const problem=validateStorageStock();if(problem)throw new Error(problem);
            await saveRooms(true);
            if(typeof window.recordUpdateTime==='function')window.recordUpdateTime();
            state.selectedItemId=null;state.selectedMarkerId=marker.id;renderStorageRoom();openDrawer();
            showToast(`✅ 已放入「${marker.name}」：${stockLabel(remaining)}`);
        }catch(error){state.rooms=before;renderStorageRoom();window.alert(`放置失败，已恢复：${error.message}`);}
    }

    function unassignItem(itemId, markerId) {
        const room = currentRoom();
        const marker = room && room.markers.find(item => item.id === markerId);
        if (!marker) return;
        marker.itemIds = marker.itemIds.filter(id => idString(id) !== idString(itemId));
        if (marker.itemSizes) delete marker.itemSizes[idString(itemId)];
        if (marker.itemStock) delete marker.itemStock[idString(itemId)];
        room.updatedAt = Date.now();
        saveRooms(true);
        renderStorageRoom();
        openDrawer();
    }

    function openItemDetail(item) {
        if (typeof window.showDetail === 'function') {
            window.showDetail(item.img, encodeURIComponent(item.remark || item.name || ''));
        } else {
            showToast(item.name || '未命名物品');
        }
    }

    function openDrawer({ revealTracked = false } = {}) {
        $('#storageLocationDrawer')?.classList.add('open');
        if (revealTracked) revealTrackedDrawerItem();
    }

    function revealTrackedDrawerItem() {
        const { trackingMarkerId, trackingItemId } = state;
        if (!trackingItemId || state.selectedMarkerId !== trackingMarkerId) return;
        requestAnimationFrame(() => {
            if (state.trackingItemId !== trackingItemId || state.trackingMarkerId !== trackingMarkerId ||
                state.selectedMarkerId !== trackingMarkerId || !$('#storageLocationDrawer')?.classList.contains('open') ||
                $('#storageRoomMode')?.hidden) return;
            const body = $('#storageDrawerBody');
            const row = body?.querySelector('.storage-item-row.is-tracked-item');
            if (!row || !body.clientHeight) return;
            const viewTop = body.getBoundingClientRect().top + body.clientTop;
            const { top, bottom, height } = row.getBoundingClientRect();
            if (top >= viewTop && bottom <= viewTop + body.clientHeight) return;
            const offset = top - viewTop - Math.max(0, (body.clientHeight - height) / 2);
            const destination = Math.max(0, Math.min(body.scrollHeight - body.clientHeight, body.scrollTop + offset));
            const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
            body.scrollTo({ top: destination, behavior: reduceMotion ? 'auto' : 'smooth' });
        });
    }

    function closeDrawer() {
        $('#storageLocationDrawer')?.classList.remove('open');
    }

    function showToast(message) {
        const toast = $('#storageToast');
        if (!toast) return;
        window.clearTimeout(state.toastTimer);
        toast.textContent = message;
        toast.classList.add('show');
        state.toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2300);
    }

    function cleanDanglingItems() {
        const valid = new Set(getInventory().map(item => idString(item.id)));
        let changed = false;
        state.rooms.forEach(room => room.markers.forEach(marker => {
            const next = marker.itemIds.filter(id => valid.has(idString(id)));
            if (next.length !== marker.itemIds.length) changed = true;
            marker.itemIds = next;
        }));
        return changed;
    }

    function saveRooms(immediate = false, reportError = true) {
        window.clearTimeout(state.saveTimer);
        const write = async () => {
            try {
                await localforage.setItem(ROOM_KEY, state.rooms);
            } catch (error) {
                console.error('保存储物间失败', error);
                if (reportError) window.alert(`储物间保存失败：${error.message}`);
                throw error;
            }
        };
        if (immediate) return write();
        state.saveTimer = window.setTimeout(() => write().catch(error => console.error(error)), 180);
    }

    function getStorageRoomBackup() {
        return JSON.parse(JSON.stringify(state.rooms));
    }

    async function importStorageRoomBackup(rooms) {
        state.rooms = normalizeRooms(rooms);
        state.activeRoomId = state.rooms[0] ? state.rooms[0].id : null;
        state.selectedMarkerId = null;
        state.selectedItemId = null;
        cleanDanglingItems();
        await saveRooms(true);
        renderStorageRoom();
    }

    async function mergeStorageRoomBackup(rooms) {
        const incoming = normalizeRooms(rooms);
        const existingIds = new Set(state.rooms.map(room => room.id));
        incoming.forEach(room => {
            if (existingIds.has(room.id)) room.id = uid('room');
            state.rooms.push(room);
        });
        cleanDanglingItems();
        if (!state.activeRoomId && state.rooms[0]) state.activeRoomId = state.rooms[0].id;
        await saveRooms(true);
        renderStorageRoom();
    }

    function onInventoryUpdatedForStorageRoom() {
        if (!state.initialized) return;
        if (cleanDanglingItems()) saveRooms();
        state.dirty = true;
        if (!$('#storageRoomMode')?.hidden) renderStorageRoom();
    }

    function findItemLocations(itemId) {
        const targetId = idString(itemId);
        const locations = [];
        for (const room of state.rooms) {
            for (const marker of room.markers) {
                if (marker.itemIds.some(id => idString(id) === targetId)) locations.push({ room, marker });
            }
        }
        return locations;
    }

    function locateItemInStorageRoom(itemId, targetLocation=null) {
        const item = findItem(itemId);
        if (!item) return;
        const locations = findItemLocations(itemId);
        if (!targetLocation && !locations.length) {
            showToast('🧭 这件物品还没有放入锚点');
            return;
        }
        if (!targetLocation && (locations.length > 1 || (locations.length && stockTotal(remainingStock(item)) > 0))) {
            setWorkspaceMode('storage');
            const dialog = $('#storageLocationsDialog');
            const list = $('#storageLocationsList');
            list.replaceChildren();
            $('#storageLocationsTitle').textContent = `${item.name || '物品'} · ${locations.length} 个位置`;
            locations.forEach(location => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'storage-location-choice';
                if (location.room.thumbnail || location.room.image) {
                    const image = document.createElement('img');
                    image.src = location.room.thumbnail || location.room.image;
                    image.alt = '';
                    button.append(image);
                }
                const label = document.createElement('span');
                label.textContent = `${location.room.name} › ${location.marker.name} · ${placementSizeLabel(location.marker, itemId)}`;
                button.append(label);
                button.addEventListener('click', () => { dialog.close(); locateItemInStorageRoom(itemId, location); });
                list.append(button);
            });
            const pending=remainingStock(item).filter(row=>row.qty>0);
            if(pending.length){
                const button=document.createElement('button');button.type='button';button.className='storage-location-choice';
                button.textContent=`尚未定位：${stockLabel(pending)} · 点击安排位置`;
                button.onclick=()=>{dialog.close();locateItemInStorageRoom(itemId,{unplaced:true});};list.append(button);
            }
            if (!dialog.open) dialog.showModal();
            return;
        }
        const location = targetLocation?.unplaced ? null : (targetLocation || locations[0]);
        window.clearTimeout(state.trackingTimer);
        state.trayQuery = '';
        if ($('#storageTraySearch')) $('#storageTraySearch').value = '';

        if (!location) {
            state.trayScope = 'unplaced';
            state.trayCollapsed = false;
            applyCollapseState(true);
            state.interaction = 'edit';
            state.selectedMarkerId = null;
            state.selectedItemId = idString(itemId);
            state.trackingMarkerId = null;
            state.trackingItemId = null;
            state.trackingPulse = false;
            if (!state.activeRoomId && state.rooms[0]) state.activeRoomId = state.rooms[0].id;
            renderStorageRoom();
            setWorkspaceMode('storage');
            requestAnimationFrame(() => {
                const card = [...document.querySelectorAll('.storage-tray-card')].find(node => node.dataset.itemId === idString(itemId));
                card?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            });
            showToast(`「${item.name || '该物品'}」还有未定位数量，请从待整理区拖入标记点`);
            return;
        }

        state.activeRoomId = location.room.id;
        state.interaction = 'browse';
        state.selectedMarkerId = location.marker.id;
        state.selectedItemId = null;
        state.trackingMarkerId = location.marker.id;
        state.trackingItemId = idString(itemId);
        state.trackingPulse = true;
        state.addingMarker=false;
        renderStorageRoom();
        setWorkspaceMode('storage');
        openDrawer({ revealTracked: true });
        requestAnimationFrame(() => {
            const frame=$('#storageSceneFrame');
            if(frame){
                state.panX=-(location.marker.x/100-.5)*frame.offsetWidth*state.zoom;
                state.panY=-(location.marker.y/100-.5)*frame.offsetHeight*state.zoom;
                applySceneViewport();
            }
            const target = [...document.querySelectorAll('.storage-marker-wrap')].find(node => node.dataset.markerId === location.marker.id);
            target?.classList.add('is-tracking');
            $('#storageSceneStage')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            target?.querySelector('.storage-marker')?.focus({ preventScroll: true });
        });
        showToast(`已定位：${location.room.name} › ${location.marker.name} · ${placementSizeLabel(location.marker, itemId)}`);
        state.trackingTimer = window.setTimeout(() => {
            document.querySelectorAll('.storage-marker-wrap.is-tracking').forEach(node => node.classList.remove('is-tracking'));
            // End the marker animation, but keep the target available when reopening its drawer.
            state.trackingPulse = false;
        }, 12000);
    }

    window.initStorageRoomMode = initStorageRoomMode;
    window.validateStorageStock = validateStorageStock;
    window.deductStoredInventoryUnit = deductStoredInventoryUnit;
    window.getStorageRoomBackup = getStorageRoomBackup;
    window.importStorageRoomBackup = importStorageRoomBackup;
    window.mergeStorageRoomBackup = mergeStorageRoomBackup;
    window.onInventoryUpdatedForStorageRoom = onInventoryUpdatedForStorageRoom;
    window.locateItemInStorageRoom = locateItemInStorageRoom;
})();
