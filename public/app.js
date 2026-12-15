(() => {
  'use strict';

  const HOST_TOKEN_KEY = 'badminton_host_token_v1';
  const LOCAL_DB_KEY = 'badminton_local_db_v1';
  const COLLAPSED_SESSIONS_KEY = 'badminton_collapsed_sessions_v1';

  function loadCollapsedSessions() {
    try {
      const raw = localStorage.getItem(COLLAPSED_SESSIONS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  }

  function saveCollapsedSessions(set) {
    try {
      localStorage.setItem(COLLAPSED_SESSIONS_KEY, JSON.stringify(Array.from(set)));
    } catch {
      // ignore
    }
  }

  const appState = {
    isOfflineLocal: false,
    isHost: false,
    hostUsername: null,
    token: sessionStorage.getItem(HOST_TOKEN_KEY) || '',
    filter: 'all',
    search: '',
    cornerCollapsed: false,
    collapsedSessions: loadCollapsedSessions(),
    data: {
      settings: {
        clubName: 'Nhóm Cầu Lông Chung',
        paymentVerifyMode: 'host_confirm',
        webhookSecret: '',
        bankId: '',
        bankName: '',
        accountNo: '',
        accountName: 'NGUYEN THANH NAM',
        qrTemplate: 'compact2',
        hostQrImage: '',
      },
      members: [],
      sessions: [],
    },
    activePicker: null,      // { sessionId, itemId }
    activeQuickReg: null,    // { sessionId, selectedMemberIds: Set, selectedItemIds: Set }
    activePayment: null,     // { sessionId, selectedMemberIds: Set, activeTab: 'vietqr'|'hostqr', payerEdited: false, titleEdited: false, viewMode: 'form'|'status', pendingBatchId: null, lastSubmitted: null }
  };

  // ---------- Helpers ----------

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatVnd(amount) {
    const num = Math.round(Number(amount) || 0);
    return `${num.toLocaleString('vi-VN')} đ`;
  }

  function formatDateVi(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
    const [y, m, d] = isoDate.split('-');
    return `${d}/${m}/${y}`;
  }

  function stripVietnameseAccents(str) {
    return String(str || '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9\s\-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
    if (id === 'paymentModal') appState.activePayment = null;
    if (id === 'itemPickerModal') appState.activePicker = null;
    if (id === 'quickRegisterModal') appState.activeQuickReg = null;
  }

  function showRestrictedDelete() {
    openModal('restrictedDeleteModal');
  }

  function copyToClipboard(text, label) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(`Đã sao chép ${label}: ${text}`, 'success'),
        () => showToast(`Nội dung ${label}: ${text}`, 'info')
      );
    } else {
      showToast(`Nội dung ${label}: ${text}`, 'info');
    }
  }

  // ---------- Accounting & Split Math ----------

  function getItemSplitStats(item) {
    const registeredCount = Array.isArray(item.participantIds) ? item.participantIds.length : 0;
    const isFixed = item.splitMode === 'fixed';
    const divisor = isFixed
      ? Math.max(1, Number(item.customHeadcount) || 1, registeredCount)
      : registeredCount;
    const perPerson = divisor > 0 ? Math.round((Number(item.amount) || 0) / divisor) : 0;
    return { registeredCount, divisor, perPerson, isFixed };
  }

  function computeSessionAccounting(session, membersMap) {
    const perMember = new Map();

    function ensureRow(memberId) {
      if (!perMember.has(memberId)) {
        const m = membersMap.get(memberId);
        perMember.set(memberId, {
          memberId,
          name: m ? m.name : 'Thành viên đã xoá',
          breakdown: [],
          owed: 0,
          paid: 0,
          pendingPaid: 0,
          remaining: 0,
          selectableRemaining: 0,
          overpaid: 0,
          status: 'none',
        });
      }
      return perMember.get(memberId);
    }

    let totalSessionAmount = 0;
    for (const item of session.items || []) {
      totalSessionAmount += Number(item.amount) || 0;
      const stats = getItemSplitStats(item);
      for (const memberId of item.participantIds || []) {
        const row = ensureRow(memberId);
        row.breakdown.push({
          itemId: item.id,
          itemName: item.name,
          perPerson: stats.perPerson,
        });
        row.owed += stats.perPerson;
      }
    }

    let totalCollected = 0;
    let totalWaitingConfirm = 0;
    for (const payment of session.payments || []) {
      const amt = Number(payment.amount) || 0;
      const row = ensureRow(payment.memberId);
      if (payment.status === 'pending') {
        totalWaitingConfirm += amt;
        row.pendingPaid += amt;
      } else {
        totalCollected += amt;
        row.paid += amt;
      }
    }

    let totalMemberOwed = 0;
    let totalMemberRemaining = 0;
    const rows = Array.from(perMember.values());

    for (const row of rows) {
      row.remaining = Math.max(0, row.owed - row.paid);
      row.selectableRemaining = Math.max(0, row.remaining - row.pendingPaid);
      row.overpaid = Math.max(0, row.paid - row.owed);
      totalMemberOwed += row.owed;
      totalMemberRemaining += row.remaining;

      if (row.owed === 0 && row.paid === 0 && row.pendingPaid === 0) {
        row.status = 'none';
      } else if (row.remaining === 0) {
        row.status = 'paid';
      } else if (row.pendingPaid > 0) {
        row.status = 'pending';
      } else if (row.paid > 0) {
        row.status = 'partial';
      } else {
        row.status = 'unpaid';
      }
    }

    rows.sort((a, b) => {
      if (b.remaining !== a.remaining) return b.remaining - a.remaining;
      return a.name.localeCompare(b.name, 'vi');
    });

    const totalPending = Math.max(0, totalSessionAmount - totalCollected);
    const isFullyPaid =
      totalSessionAmount > 0 ? totalCollected >= totalSessionAmount && totalMemberRemaining === 0 : rows.every((r) => r.remaining === 0);

    return {
      totalSessionAmount,
      totalCollected,
      totalWaitingConfirm,
      totalPending,
      totalMemberOwed,
      totalMemberRemaining,
      isFullyPaid,
      rows,
      rowsByMemberId: perMember,
    };
  }

  function computeGlobalSummary() {
    const membersMap = new Map(appState.data.members.map((m) => [m.id, m]));
    const memberTotals = new Map();

    for (const m of appState.data.members) {
      memberTotals.set(m.id, {
        memberId: m.id,
        name: m.name,
        totalOwed: 0,
        totalPaid: 0,
        totalRemaining: 0,
      });
    }

    let totalSessions = appState.data.sessions.length;
    let totalDivided = 0;
    let totalCollected = 0;

    for (const session of appState.data.sessions) {
      const acc = computeSessionAccounting(session, membersMap);
      totalDivided += acc.totalSessionAmount;
      totalCollected += acc.totalCollected;
      for (const row of acc.rows) {
        if (!memberTotals.has(row.memberId)) {
          memberTotals.set(row.memberId, {
            memberId: row.memberId,
            name: row.name,
            totalOwed: 0,
            totalPaid: 0,
            totalRemaining: 0,
          });
        }
        const entry = memberTotals.get(row.memberId);
        entry.totalOwed += row.owed;
        entry.totalPaid += row.paid;
        entry.totalRemaining += row.remaining;
      }
    }

    const totalPending = Math.max(0, totalDivided - totalCollected);
    return {
      totalSessions,
      totalDivided,
      totalCollected,
      totalPending,
      memberTotals,
    };
  }

  // ---------- Local Fallback Storage (when opened without Node server) ----------

  function createLocalFallbackDb() {
    const today = new Date().toISOString().slice(0, 10);
    return {
      settings: {
        clubName: 'Nhóm Cầu Lông Chung',
        hostUsername: 'NguyenThanhNam',
        hostPassword: 'Tn20122007',
        bankId: '',
        bankName: '',
        accountNo: '',
        accountName: 'NGUYEN THANH NAM',
        qrTemplate: 'compact2',
        hostQrImage: '',
      },
      members: [
        { id: 'm_nam', name: 'Nam (Host)', note: 'Chủ nhóm' },
        { id: 'm_minh', name: 'Minh', note: '' },
        { id: 'm_hung', name: 'Hùng', note: '' },
        { id: 'm_tuan', name: 'Tuấn', note: '' },
        { id: 'm_linh', name: 'Linh', note: '' },
        { id: 'm_khanh', name: 'Khánh', note: '' },
      ],
      sessions: [
        {
          id: 's_sample_1',
          title: 'Buổi cầu lông mẫu (Sân 2 • 19h-21h)',
          date: today,
          targetCount: 6,
          note: 'Dữ liệu mẫu chế độ tĩnh — chạy npm start để đồng bộ nhiều người.',
          items: [
            {
              id: 'i_sample_1',
              name: 'Tiền buổi đánh',
              amount: 240000,
              splitMode: 'auto',
              customHeadcount: 6,
              participantIds: ['m_nam', 'm_minh', 'm_hung', 'm_tuan', 'm_linh', 'm_khanh'],
            },
            {
              id: 'i_sample_2',
              name: 'Tiền nước',
              amount: 50000,
              splitMode: 'auto',
              customHeadcount: 5,
              participantIds: ['m_nam', 'm_minh', 'm_hung', 'm_tuan', 'm_linh'],
            },
            {
              id: 'i_sample_3',
              name: 'Tiền ăn sau buổi đánh',
              amount: 300000,
              splitMode: 'auto',
              customHeadcount: 3,
              participantIds: ['m_nam', 'm_minh', 'm_hung'],
            },
          ],
          payments: [
            {
              id: 'p_sample_1',
              batchId: 'b_sample_1',
              memberId: 'm_nam',
              amount: 150000,
              payerName: 'Nam',
              paidForNames: ['Nam (Host)'],
              method: 'vietqr',
              note: 'Đã đóng mẫu',
              createdAt: new Date().toISOString(),
            },
          ],
        },
      ],
    };
  }

  function loadLocalDb() {
    try {
      const raw = localStorage.getItem(LOCAL_DB_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
    const fresh = createLocalFallbackDb();
    saveLocalDb(fresh);
    return fresh;
  }

  function saveLocalDb(db) {
    localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(db));
  }

  function genLocalId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  // ---------- Unified Data Transport (Server API or Local Fallback) ----------

  async function apiRequest(path, options = {}) {
    if (appState.isOfflineLocal) {
      return handleLocalApi(path, options);
    }

    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (appState.token) {
      headers.Authorization = `Bearer ${appState.token}`;
    }

    const response = await fetch(path, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 403 && data.error === 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ') {
        showRestrictedDelete();
      }
      throw new Error(data.error || 'Có lỗi xảy ra khi kết nối máy chủ.');
    }
    return data;
  }

  function handleLocalApi(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body || {};
    const db = loadLocalDb();

    if (method === 'GET' && path === '/api/state') {
      return {
        settings: db.settings,
        members: db.members,
        sessions: db.sessions,
        isHost: appState.isHost,
        hostUsername: appState.isHost ? db.settings.hostUsername : null,
      };
    }

    if (method === 'POST' && path === '/api/auth/login') {
      if (body.username !== db.settings.hostUsername || body.password !== db.settings.hostPassword) {
        throw new Error('Sai tên đăng nhập hoặc mật khẩu HOST.');
      }
      return { token: 'local-host-token', username: db.settings.hostUsername, isHost: true };
    }

    if (method === 'POST' && path === '/api/members') {
      const name = (body.name || '').trim();
      if (!name) throw new Error('Vui lòng nhập tên thành viên.');
      if (db.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`Thành viên "${name}" đã có trong danh sách.`);
      }
      const member = { id: genLocalId('m'), name, note: (body.note || '').trim() };
      db.members.push(member);
      saveLocalDb(db);
      return { member, state: db };
    }

    if (method === 'DELETE' && path.startsWith('/api/members/')) {
      if (!appState.isHost) throw new Error('LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');
      const id = decodeURIComponent(path.split('/')[3]);
      db.members = db.members.filter((m) => m.id !== id);
      db.sessions.forEach((s) => {
        s.items.forEach((i) => {
          i.participantIds = i.participantIds.filter((pid) => pid !== id);
        });
        s.payments = s.payments.filter((p) => p.memberId !== id);
      });
      saveLocalDb(db);
      return { state: db };
    }

    if (method === 'POST' && path === '/api/sessions') {
      if (!appState.isHost) throw new Error('Chỉ HOST mới có thể thêm buổi đánh.');
      const session = {
        id: genLocalId('s'),
        title: (body.title || '').trim() || `Buổi đánh ngày ${formatDateVi(body.date)}`,
        date: body.date,
        targetCount: Number(body.targetCount) || 0,
        note: (body.note || '').trim(),
        items: (body.items || []).map((i) => ({ ...i, id: i.id || genLocalId('i') })),
        payments: [],
      };
      db.sessions.unshift(session);
      saveLocalDb(db);
      return { session, state: db };
    }

    const sessionExact = path.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionExact && method === 'PATCH') {
      if (!appState.isHost) throw new Error('Chỉ HOST mới có thể sửa buổi đánh.');
      const sid = decodeURIComponent(sessionExact[1]);
      const session = db.sessions.find((s) => s.id === sid);
      if (!session) throw new Error('Không tìm thấy buổi đánh.');
      Object.assign(session, {
        date: body.date ?? session.date,
        title: body.title ?? session.title,
        targetCount: body.targetCount ?? session.targetCount,
        note: body.note ?? session.note,
        items: body.items ? body.items.map((i) => ({ ...i, id: i.id || genLocalId('i') })) : session.items,
      });
      saveLocalDb(db);
      return { session, state: db };
    }

    if (sessionExact && method === 'DELETE') {
      if (!appState.isHost) throw new Error('LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');
      const sid = decodeURIComponent(sessionExact[1]);
      db.sessions = db.sessions.filter((s) => s.id !== sid);
      saveLocalDb(db);
      return { state: db };
    }

    const addItemMatch = path.match(/^\/api\/sessions\/([^/]+)\/items$/);
    if (addItemMatch && method === 'POST') {
      if (!appState.isHost) throw new Error('Chỉ HOST mới có thể thêm khoản tiền.');
      const session = db.sessions.find((s) => s.id === decodeURIComponent(addItemMatch[1]));
      const item = { ...body, id: genLocalId('i'), participantIds: body.participantIds || [] };
      session.items.push(item);
      saveLocalDb(db);
      return { item, state: db };
    }

    const deleteItemMatch = path.match(/^\/api\/sessions\/([^/]+)\/items\/([^/]+)$/);
    if (deleteItemMatch && method === 'DELETE') {
      if (!appState.isHost) throw new Error('LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');
      const session = db.sessions.find((s) => s.id === decodeURIComponent(deleteItemMatch[1]));
      const itemId = decodeURIComponent(deleteItemMatch[2]);
      session.items = session.items.filter((i) => i.id !== itemId);
      saveLocalDb(db);
      return { state: db };
    }

    const addPartMatch = path.match(/^\/api\/sessions\/([^/]+)\/items\/([^/]+)\/participants$/);
    if (addPartMatch && method === 'POST') {
      const session = db.sessions.find((s) => s.id === decodeURIComponent(addPartMatch[1]));
      const item = session.items.find((i) => i.id === decodeURIComponent(addPartMatch[2]));
      for (const mid of body.memberIds || []) {
        if (!item.participantIds.includes(mid)) item.participantIds.push(mid);
      }
      saveLocalDb(db);
      return { state: db };
    }

    const removePartMatch = path.match(/^\/api\/sessions\/([^/]+)\/items\/([^/]+)\/participants\/([^/]+)$/);
    if (removePartMatch && method === 'DELETE') {
      if (!appState.isHost) throw new Error('LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');
      const session = db.sessions.find((s) => s.id === decodeURIComponent(removePartMatch[1]));
      const item = session.items.find((i) => i.id === decodeURIComponent(removePartMatch[2]));
      const mid = decodeURIComponent(removePartMatch[3]);
      item.participantIds = item.participantIds.filter((id) => id !== mid);
      saveLocalDb(db);
      return { state: db };
    }

    const regMatch = path.match(/^\/api\/sessions\/([^/]+)\/register$/);
    if (regMatch && method === 'POST') {
      const session = db.sessions.find((s) => s.id === decodeURIComponent(regMatch[1]));
      const itemIds = new Set(body.itemIds || []);
      for (const item of session.items) {
        if (itemIds.has(item.id)) {
          for (const mid of body.memberIds || []) {
            if (!item.participantIds.includes(mid)) item.participantIds.push(mid);
          }
        }
      }
      saveLocalDb(db);
      return { state: db };
    }

    const payMatch = path.match(/^\/api\/sessions\/([^/]+)\/payments$/);
    if (payMatch && method === 'POST') {
      const session = db.sessions.find((s) => s.id === decodeURIComponent(payMatch[1]));
      const memberMap = new Map(db.members.map((m) => [m.id, m.name]));
      const batchId = genLocalId('b');
      const refCode = `CL${Math.floor(1000 + Math.random() * 9000)}`;
      const payerName = (body.payerName || '').trim() || 'Thành viên';
      const title = (body.title || '').trim() || `${payerName} ${formatDateVi(session.date)}`;
      const paidForNames = (body.entries || []).map((e) => memberMap.get(e.memberId) || '');
      const now = new Date().toISOString();
      const verifyMode = db.settings.paymentVerifyMode || 'host_confirm';
      const isAutoConfirmed = appState.isHost || verifyMode === 'instant';
      const status = isAutoConfirmed ? 'confirmed' : 'pending';
      for (const entry of body.entries || []) {
        session.payments.push({
          id: genLocalId('p'),
          batchId,
          refCode,
          title,
          memberId: entry.memberId,
          amount: Number(entry.amount) || 0,
          payerName,
          paidForNames,
          method: body.method || 'vietqr',
          status,
          confirmedBy: isAutoConfirmed ? (appState.isHost ? 'host' : 'self') : null,
          confirmedAt: isAutoConfirmed ? now : null,
          note: body.note || '',
          createdAt: now,
        });
      }
      saveLocalDb(db);
      return { batchId, refCode, title, status, state: db };
    }

    const confirmBatchMatch = path.match(/^\/api\/sessions\/([^/]+)\/payments\/batch\/([^/]+)\/confirm$/);
    if (confirmBatchMatch && method === 'POST') {
      if (!appState.isHost) throw new Error('Chỉ HOST mới có thể xác nhận đã nhận tiền.');
      const session = db.sessions.find((s) => s.id === decodeURIComponent(confirmBatchMatch[1]));
      const batchId = decodeURIComponent(confirmBatchMatch[2]);
      const now = new Date().toISOString();
      for (const p of session.payments) {
        if ((p.batchId || p.id) === batchId) {
          p.status = 'confirmed';
          p.confirmedBy = 'host';
          p.confirmedAt = now;
        }
      }
      saveLocalDb(db);
      return { state: db };
    }

    const delPayMatch = path.match(/^\/api\/sessions\/([^/]+)\/payments\/([^/]+)$/);
    if (delPayMatch && method === 'DELETE') {
      if (!appState.isHost) throw new Error('LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');
      const session = db.sessions.find((s) => s.id === decodeURIComponent(delPayMatch[1]));
      const pid = decodeURIComponent(delPayMatch[2]);
      session.payments = session.payments.filter((p) => p.id !== pid);
      saveLocalDb(db);
      return { state: db };
    }

    if (method === 'PUT' && path === '/api/settings') {
      if (!appState.isHost) throw new Error('Chỉ HOST mới có quyền cài đặt.');
      if (body.clubName !== undefined) db.settings.clubName = body.clubName || 'Nhóm Cầu Lông Chung';
      if (body.bankId !== undefined) db.settings.bankId = body.bankId;
      if (body.bankName !== undefined) db.settings.bankName = body.bankName;
      if (body.accountNo !== undefined) db.settings.accountNo = body.accountNo;
      if (body.accountName !== undefined) db.settings.accountName = body.accountName;
      if (body.qrTemplate !== undefined) db.settings.qrTemplate = body.qrTemplate;
      if (body.paymentVerifyMode !== undefined) db.settings.paymentVerifyMode = body.paymentVerifyMode;
      if (body.clearQrImage) db.settings.hostQrImage = '';
      if (body.newPassword) db.settings.hostPassword = body.newPassword;
      saveLocalDb(db);
      return { state: db };
    }

    if (method === 'POST' && path === '/api/settings/qr-image') {
      if (!appState.isHost) throw new Error('Chỉ HOST mới có quyền tải ảnh QR.');
      db.settings.hostQrImage = body.dataUrl;
      saveLocalDb(db);
      return { state: db };
    }

    if (method === 'POST' && path === '/api/admin/clear-all') {
      if (!appState.isHost) throw new Error('LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');
      db.sessions = [];
      saveLocalDb(db);
      return { state: db };
    }

    throw new Error('Thao tác không được hỗ trợ ở chế độ ngoại tuyến.');
  }

  async function refreshState() {
    try {
      if (window.location.protocol === 'file:') {
        appState.isOfflineLocal = true;
      }
      const res = await apiRequest('/api/state');
      appState.data = {
        settings: res.settings,
        members: res.members,
        sessions: res.sessions,
      };
      if (typeof res.isHost === 'boolean') {
        appState.isHost = res.isHost;
        appState.hostUsername = res.hostUsername || null;
        if (!res.isHost && appState.token) {
          appState.token = '';
          sessionStorage.removeItem(HOST_TOKEN_KEY);
        }
      }
    } catch {
      appState.isOfflineLocal = true;
      const localDb = loadLocalDb();
      appState.data = localDb;
    }
    renderAll();
  }

  function applyStatePayload(payload) {
    if (payload && payload.state) {
      appState.data = payload.state;
      renderAll();
    }
  }

  function connectLiveEvents() {
    if (appState.isOfflineLocal || typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource('/api/events');
      es.addEventListener('state', () => {
        refreshState();
      });
    } catch {
      // ignore if unsupported
    }
  }

  // ---------- Render UI ----------

  function renderAll() {
    renderHeaderAndMode();
    renderMembers();
    renderSessions();
    renderSummaryCorner();
    if (appState.activePicker) renderItemPickerBody();
    if (appState.activePayment) renderPaymentModalBody();
  }

  function renderHeaderAndMode() {
    const clubTitle = document.getElementById('clubTitle');
    clubTitle.textContent = appState.data.settings.clubName || 'Nhóm Cầu Lông Chung';

    const storageBanner = document.getElementById('storageModeBanner');
    if (appState.isOfflineLocal) {
      storageBanner.classList.remove('hidden');
      storageBanner.textContent =
        'Đang mở ở chế độ tệp cục bộ (localStorage trên máy này). Để nhiều thành viên vào cùng một trang web, hãy chạy lệnh "npm start" và truy cập qua http://localhost:3000.';
    } else {
      storageBanner.classList.add('hidden');
    }

    const modeBadge = document.getElementById('modeBadge');
    const modeBadgeText = document.getElementById('modeBadgeText');
    const btnSwitchHost = document.getElementById('btnSwitchHost');
    const btnLogoutHost = document.getElementById('btnLogoutHost');
    const btnAddSessionTop = document.getElementById('btnAddSessionTop');
    const btnHostSettings = document.getElementById('btnHostSettings');
    const roleBanner = document.getElementById('roleBanner');
    const roleBannerTitle = document.getElementById('roleBannerTitle');
    const roleBannerDesc = document.getElementById('roleBannerDesc');
    const btnBannerNewSession = document.getElementById('btnBannerNewSession');
    const btnToolbarAddSession = document.getElementById('btnToolbarAddSession');
    const memberDeleteHint = document.getElementById('memberDeleteHint');

    if (appState.isHost) {
      modeBadge.className = 'mode-badge mode-host';
      modeBadgeText.textContent = `👑 Đang ở HOST (${appState.hostUsername || 'NguyenThanhNam'})`;
      btnSwitchHost.classList.add('hidden');
      btnLogoutHost.classList.remove('hidden');
      btnAddSessionTop.classList.remove('hidden');
      btnHostSettings.classList.remove('hidden');

      roleBanner.className = 'role-banner role-banner-host';
      roleBannerTitle.textContent = 'Chế độ HOST đang bật';
      roleBannerDesc.innerHTML =
        'Bạn có toàn quyền: tạo <strong>&lt;+&gt; Nhóm đánh</strong>, điền hoặc sửa tiền từng khoản, thêm/xoá thành viên và cài đặt tài khoản VietQR / ảnh QR.';
      btnBannerNewSession.className = 'btn btn-host';
      btnBannerNewSession.innerHTML = '<span>+ Nhóm đánh</span>';
      btnToolbarAddSession.className = 'btn btn-host';
      btnToolbarAddSession.innerHTML = '<span>+ Nhóm đánh</span>';
      memberDeleteHint.classList.add('hidden');
    } else {
      modeBadge.className = 'mode-badge mode-member';
      modeBadgeText.textContent = 'Chế độ: Người tự đăng kí';
      btnSwitchHost.classList.remove('hidden');
      btnLogoutHost.classList.add('hidden');
      btnAddSessionTop.classList.add('hidden');
      btnHostSettings.classList.add('hidden');

      roleBanner.className = 'role-banner role-banner-member';
      roleBannerTitle.textContent = 'Chế độ mặc định: Người tự đăng kí';
      roleBannerDesc.innerHTML =
        'Bạn có thể thêm tên thành viên, tự chọn tên vào từng mục của buổi đánh và bấm Thanh toán (VietQR). Chỉ thêm tên &amp; thanh toán — nếu cần xoá vui lòng <span class="highlight-contact">LIÊN HỆ RIÊNG NAM ĐỂ XOÁ</span>.';
      btnBannerNewSession.className = 'btn btn-locked';
      btnBannerNewSession.innerHTML = '<span>🔒 + Nhóm đánh (HOST)</span>';
      btnToolbarAddSession.className = 'btn btn-locked';
      btnToolbarAddSession.innerHTML = '<span>🔒 + Nhóm đánh (HOST)</span>';
      memberDeleteHint.classList.remove('hidden');
    }
  }

  function renderMembers() {
    const summary = computeGlobalSummary();
    const listEl = document.getElementById('memberChipsList');
    const countBadge = document.getElementById('memberCountBadge');
    const members = appState.data.members || [];
    countBadge.textContent = `${members.length} thành viên`;

    if (members.length === 0) {
      listEl.innerHTML = '<p class="text-muted-sm">Chưa có thành viên nào. Hãy nhập tên ở trên để thêm.</p>';
      return;
    }

    listEl.innerHTML = members
      .map((member) => {
        const totals = summary.memberTotals.get(member.id);
        const rem = totals ? totals.totalRemaining : 0;
        const owed = totals ? totals.totalOwed : 0;
        let badgeHtml = '';
        if (rem > 0) {
          badgeHtml = `<span class="member-chip-debt pill-unpaid">Thiếu ${formatVnd(rem)}</span>`;
        } else if (owed > 0) {
          badgeHtml = `<span class="member-chip-debt pill-paid">Đủ</span>`;
        }

        const noteHtml = member.note ? `<span class="member-chip-note">(${escapeHtml(member.note)})</span>` : '';
        const actionBtn = appState.isHost
          ? `<button class="chip-action-btn delete-host" data-action="delete-member" data-id="${escapeHtml(member.id)}" title="Xoá thành viên">&times;</button>`
          : `<button class="chip-action-btn delete-locked" data-action="restricted-delete" title="LIÊN HỆ RIÊNG NAM ĐỂ XOÁ">🔒</button>`;

        return `
          <div class="member-chip">
            <span>${escapeHtml(member.name)}</span>
            ${noteHtml}
            ${badgeHtml}
            ${actionBtn}
          </div>
        `;
      })
      .join('');
  }

  function renderSessions() {
    const container = document.getElementById('sessionsList');
    const membersMap = new Map(appState.data.members.map((m) => [m.id, m]));
    const query = appState.search.trim().toLowerCase();

    const filtered = appState.data.sessions.filter((session) => {
      const acc = computeSessionAccounting(session, membersMap);
      if (appState.filter === 'unpaid' && acc.isFullyPaid) return false;
      if (appState.filter === 'paid' && !acc.isFullyPaid) return false;

      if (query) {
        const inTitle = (session.title || '').toLowerCase().includes(query);
        const inDate = formatDateVi(session.date).toLowerCase().includes(query) || (session.date || '').includes(query);
        const inNote = (session.note || '').toLowerCase().includes(query);
        const inMembers = acc.rows.some((r) => r.name.toLowerCase().includes(query));
        const inItems = (session.items || []).some((i) => i.name.toLowerCase().includes(query));
        if (!inTitle && !inDate && !inNote && !inMembers && !inItems) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>Chưa có buổi đánh nào phù hợp.</strong></p>
          <p class="text-muted-sm">${
            appState.isHost
              ? 'Bấm nút "+ Nhóm đánh" để tạo buổi đánh cầu lông đầu tiên.'
              : 'Đang chờ HOST tạo buổi đánh mới (hoặc thử xoá bộ lọc tìm kiếm).'
          }</p>
        </div>
      `;
      return;
    }

    const toggleAllBtn = document.getElementById('btnToggleAllSessions');
    if (toggleAllBtn) {
      const anyExpanded = filtered.some((s) => !appState.collapsedSessions.has(s.id));
      toggleAllBtn.textContent = anyExpanded ? '▾ Thu gọn tất cả' : '▸ Mở rộng tất cả';
    }

    container.innerHTML = filtered
      .map((session) => renderSessionCard(session, membersMap))
      .join('');
  }

  function renderSessionCard(session, membersMap) {
    const isCollapsed = appState.collapsedSessions.has(session.id);
    const acc = computeSessionAccounting(session, membersMap);
    const uniquePlayers = new Set();
    for (const item of session.items || []) {
      for (const pid of item.participantIds || []) uniquePlayers.add(pid);
    }

    const progressPct =
      acc.totalSessionAmount > 0
        ? Math.min(100, Math.round((acc.totalCollected / acc.totalSessionAmount) * 100))
        : 0;

    const targetLabel =
      session.targetCount > 0
        ? `${uniquePlayers.size}/${session.targetCount} người`
        : `${uniquePlayers.size} người tham gia`;

    const statusBadge = acc.isFullyPaid
      ? '<span class="pill pill-paid">Đã thu đủ</span>'
      : acc.totalWaitingConfirm > 0
      ? `<span class="pill pill-partial">Chờ xác nhận ${formatVnd(acc.totalWaitingConfirm)}</span>`
      : '<span class="pill pill-unpaid">Đang thu tiền</span>';

    const hostControls = appState.isHost
      ? `
        <button class="btn btn-sm btn-secondary" data-action="edit-session" data-session-id="${escapeHtml(session.id)}" type="button">✏️ Điền tiền / Sửa buổi</button>
        <button class="btn btn-sm btn-outline" data-action="add-item" data-session-id="${escapeHtml(session.id)}" type="button">+ Thêm khoản</button>
        <button class="btn btn-sm btn-danger-soft" data-action="delete-session" data-session-id="${escapeHtml(session.id)}" type="button">🗑️ Xoá buổi</button>
      `
      : `
        <button class="btn btn-sm btn-locked" data-action="restricted-delete" type="button" title="LIÊN HỆ RIÊNG NAM ĐỂ XOÁ">🔒 Xoá</button>
      `;

    const itemsHtml = (session.items || [])
      .map((item) => {
        const stats = getItemSplitStats(item);
        const splitDesc =
          stats.divisor > 0
            ? stats.isFixed
              ? `Chia cố định ${stats.divisor} người (đã chọn ${stats.registeredCount})`
              : `${stats.registeredCount} người tham gia`
            : 'Chưa có người tham gia';

        const participantsHtml = (item.participantIds || [])
          .map((pid) => {
            const m = membersMap.get(pid);
            const name = m ? m.name : 'Đã xoá';
            const removeBtn = appState.isHost
              ? `<button type="button" data-action="remove-participant" data-session-id="${escapeHtml(session.id)}" data-item-id="${escapeHtml(item.id)}" data-member-id="${escapeHtml(pid)}" title="Bỏ người này">&times;</button>`
              : `<button type="button" data-action="restricted-delete" title="LIÊN HỆ RIÊNG NAM ĐỂ XOÁ">🔒</button>`;
            return `<span class="participant-tag">${escapeHtml(name)} ${removeBtn}</span>`;
          })
          .join('');

        const hostDeleteItemBtn =
          appState.isHost && session.items.length > 1
            ? `<button class="btn btn-xs btn-danger-soft" type="button" data-action="delete-item" data-session-id="${escapeHtml(session.id)}" data-item-id="${escapeHtml(item.id)}">Xoá mục</button>`
            : '';

        return `
          <div class="item-card">
            <div class="item-card-top">
              <h4 class="item-name">${escapeHtml(item.name)}</h4>
              <div class="item-amount">${formatVnd(item.amount)}</div>
            </div>
            <div class="item-split-meta">
              <span>${escapeHtml(splitDesc)}</span>
              <span class="item-per-person">${stats.divisor > 0 ? `${formatVnd(stats.perPerson)} / người` : '—'}</span>
            </div>
            <div class="item-participants">
              ${participantsHtml || '<span class="text-muted-sm">Chưa có ai — bấm nút bên dưới để thêm tên</span>'}
            </div>
            <div class="item-card-footer">
              <button class="btn btn-xs btn-secondary" type="button" data-action="open-item-picker" data-session-id="${escapeHtml(session.id)}" data-item-id="${escapeHtml(item.id)}">
                + Thêm người vào mục này
              </button>
              ${hostDeleteItemBtn}
            </div>
          </div>
        `;
      })
      .join('');

    const rowsHtml = acc.rows
      .map((row) => {
        const itemsText = row.breakdown
          .map((b) => `${escapeHtml(b.itemName)}: ${formatVnd(b.perPerson)}`)
          .join(' • ');

        let statusHtml = '<span class="pill pill-neutral">0 đ</span>';
        if (row.status === 'paid') {
          statusHtml = `<span class="pill pill-paid">✓ Thành công${row.overpaid > 0 ? ` (+${formatVnd(row.overpaid)})` : ''}</span>`;
        } else if (row.status === 'pending') {
          statusHtml = `<span class="pill pill-partial">⏳ Chờ nhận ${formatVnd(row.pendingPaid)}</span>`;
        } else if (row.status === 'partial') {
          statusHtml = `<span class="pill pill-partial">Thiếu ${formatVnd(row.remaining)}</span>`;
        } else if (row.status === 'unpaid') {
          statusHtml = `<span class="pill pill-unpaid">Chưa đóng</span>`;
        }

        const quickPayBtn =
          row.selectableRemaining > 0
            ? `<button class="btn btn-sm btn-primary" type="button" data-action="open-payment-member" data-session-id="${escapeHtml(session.id)}" data-member-id="${escapeHtml(row.memberId)}">💳 Thanh toán</button>`
            : '';

        return `
          <tr>
            <td>
              <strong>${escapeHtml(row.name)}</strong>
              <div class="split-items-detail">${itemsText || 'Chưa tham gia mục nào'}</div>
            </td>
            <td><strong>${formatVnd(row.owed)}</strong></td>
            <td>${formatVnd(row.paid)}</td>
            <td><strong>${formatVnd(row.remaining)}</strong></td>
            <td>${statusHtml}</td>
            <td>${quickPayBtn}</td>
          </tr>
        `;
      })
      .join('');

    // Group payments by batchId for clear display
    const batches = [];
    const batchMap = new Map();
    for (const p of session.payments || []) {
      const key = p.batchId || p.id;
      if (!batchMap.has(key)) {
        const group = {
          batchId: key,
          ids: [p.id],
          title: p.title || `${p.payerName} ${formatDateVi(session.date)}`,
          refCode: p.refCode || '',
          payerName: p.payerName,
          paidForNames: p.paidForNames || [],
          totalAmount: Number(p.amount) || 0,
          status: p.status === 'pending' ? 'pending' : 'confirmed',
          confirmedBy: p.confirmedBy || 'host',
          note: p.note,
          createdAt: p.createdAt,
          payments: [p],
        };
        batchMap.set(key, group);
        batches.push(group);
      } else {
        const group = batchMap.get(key);
        group.ids.push(p.id);
        group.totalAmount += Number(p.amount) || 0;
        if (p.status === 'pending') group.status = 'pending';
        group.payments.push(p);
      }
    }

    const paymentHistoryHtml =
      batches.length > 0
        ? `
          <div class="payment-history-box">
            <h5 class="payment-history-title">Lịch sử thanh toán (${batches.length} giao dịch)</h5>
            ${batches
              .slice()
              .reverse()
              .map((b) => {
                const forList = b.paidForNames.length ? b.paidForNames.join(', ') : '';
                const isBatchPending = b.status === 'pending';
                const statusPill = isBatchPending
                  ? `<span class="pill pill-partial">⏳ Chờ xác nhận nhận tiền</span>`
                  : `<span class="pill pill-paid">✓ Đã nhận tiền${b.confirmedBy === 'webhook' ? ' (Auto Webhook)' : ''}</span>`;

                const hostConfirmBtn =
                  appState.isHost && isBatchPending
                    ? `<button class="btn btn-xs btn-primary" type="button" data-action="confirm-payment-batch" data-session-id="${escapeHtml(session.id)}" data-batch-id="${escapeHtml(b.batchId)}">✅ Xác nhận đã nhận tiền</button>`
                    : '';

                const removePayBtns = b.payments
                  .map((p) => {
                    const memberName = (membersMap.get(p.memberId) || {}).name || 'TV';
                    return appState.isHost
                      ? `<button class="btn btn-xs btn-danger-soft" type="button" data-action="delete-payment" data-session-id="${escapeHtml(session.id)}" data-payment-id="${escapeHtml(p.id)}" title="Xoá khoản đóng của ${escapeHtml(memberName)}">Xoá (${escapeHtml(memberName)})</button>`
                      : '';
                  })
                  .join(' ');
                const lockedNoticeBtn = !appState.isHost
                  ? `<button class="btn btn-xs btn-locked" type="button" data-action="restricted-delete" title="LIÊN HỆ RIÊNG NAM ĐỂ XOÁ">🔒</button>`
                  : removePayBtns;

                return `
                  <div class="payment-log-row">
                    <div>
                      <div>
                        <strong>${escapeHtml(b.title)}</strong> • <strong>${formatVnd(b.totalAmount)}</strong> ${statusPill}
                      </div>
                      <div class="split-items-detail">
                        ${forList ? `Thanh toán cho: <strong>${escapeHtml(forList)}</strong>` : ''}
                        ${b.refCode ? ` • Mã: ${escapeHtml(b.refCode)}` : ''}
                        ${b.note ? ` • (${escapeHtml(b.note)})` : ''}
                      </div>
                    </div>
                    <div style="display:flex;gap:4px;flex-wrap:wrap;">${hostConfirmBtn}${lockedNoticeBtn}</div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        : '';

    const payBtnLabel =
      acc.totalPending > 0
        ? `💳 Thanh toán ngay (Còn ${formatVnd(acc.totalPending)})`
        : '💳 Thanh toán (VietQR)';

    return `
      <article class="session-card ${isCollapsed ? 'is-collapsed' : ''}" data-session-id="${escapeHtml(session.id)}">
        <div class="session-header">
          <div class="session-header-toggle-area" data-action="toggle-session-collapse" data-session-id="${escapeHtml(session.id)}">
            <div class="session-meta-top">
              <span class="date-badge">📅 ${escapeHtml(formatDateVi(session.date))}</span>
              <span class="pill pill-neutral">👥 ${escapeHtml(targetLabel)}</span>
              ${statusBadge}
              <button class="btn-collapse-toggle" type="button">
                ${isCollapsed ? '▸ Xem chi tiết' : '▾ Thu gọn'}
              </button>
            </div>
            <h3 class="session-title">${escapeHtml(session.title)}</h3>
            ${session.note ? `<p class="session-note">${escapeHtml(session.note)}</p>` : ''}
          </div>

          <div class="session-header-right">
            <div class="session-money-summary">
              <div class="session-total-big">Tổng buổi: ${formatVnd(acc.totalSessionAmount)}</div>
              <div class="session-paid-progress">
                Đã nhận: <strong>${formatVnd(acc.totalCollected)}</strong>
                ${acc.totalWaitingConfirm > 0 ? ` • Chờ duyệt: <strong>${formatVnd(acc.totalWaitingConfirm)}</strong>` : ''}
                • Còn thiếu: <strong>${formatVnd(acc.totalPending)}</strong>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width:${progressPct}%"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- Always-visible prominent mobile-friendly action bar -->
        <div class="session-quick-bar">
          <div class="session-quick-bar-left">
            <button class="btn btn-pay-cta" type="button" data-action="open-payment" data-session-id="${escapeHtml(session.id)}">
              ${payBtnLabel}
            </button>
            <button class="btn btn-secondary btn-reg-cta" type="button" data-action="open-quick-register" data-session-id="${escapeHtml(session.id)}">
              🙋 Tự đăng ký tên
            </button>
          </div>
          <div class="session-quick-bar-right">
            ${hostControls}
          </div>
        </div>

        <div class="session-body ${isCollapsed ? 'hidden' : ''}">
          <div class="items-grid">
            ${itemsHtml}
          </div>

          <div class="split-section">
            <div class="split-section-header">
              <h4>📋 Bảng chia đầu người (${acc.rows.length} người đã vào buổi)</h4>
              <button class="btn btn-sm btn-primary" type="button" data-action="open-payment" data-session-id="${escapeHtml(session.id)}">
                Chọn &lt;Thanh toán cho&gt; nhiều người
              </button>
            </div>
            ${
              acc.rows.length > 0
                ? `
                  <div class="split-table-wrap">
                    <table class="split-table">
                      <thead>
                        <tr>
                          <th>Thành viên &amp; Các mục</th>
                          <th>Phải đóng</th>
                          <th>Đã nhận</th>
                          <th>Còn thiếu</th>
                          <th>Trạng thái</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>${rowsHtml}</tbody>
                    </table>
                  </div>
                `
                : '<p class="text-muted-sm">Chưa có người nào trong buổi này. Bấm "Tự đăng ký tên" hoặc "+ Thêm người vào mục này" để tham gia.</p>'
            }
            ${paymentHistoryHtml}
          </div>
        </div>
      </article>
    `;
  }

  function renderSummaryCorner() {
    const summary = computeGlobalSummary();
    document.getElementById('cornerTotalSessions').textContent = `${summary.totalSessions} buổi`;
    document.getElementById('cornerTotalAmount').textContent = formatVnd(summary.totalDivided);
    document.getElementById('cornerTotalPaid').textContent = formatVnd(summary.totalCollected);
    document.getElementById('cornerTotalUnpaid').textContent = formatVnd(summary.totalPending);
  }

  // ---------- Modal Workflows ----------

  function requireHostOrPrompt(message) {
    if (appState.isHost) return true;
    showToast(message || 'Vui lòng đăng nhập quyền HOST ở trên góc.', 'info');
    openHostLoginModal();
    return false;
  }

  function openHostLoginModal() {
    document.getElementById('loginError').classList.add('hidden');
    document.getElementById('hostLoginForm').reset();
    openModal('hostLoginModal');
    setTimeout(() => document.getElementById('loginUsername').focus(), 50);
  }

  // Create / Edit Session Modal (HOST)
  let draftEditorItems = [];

  function openSessionModal(existingSession = null) {
    if (!requireHostOrPrompt('Chỉ HOST mới có thể tạo hoặc sửa nhóm đánh.')) return;
    document.getElementById('sessionFormError').classList.add('hidden');
    const isEdit = Boolean(existingSession);
    document.getElementById('sessionModalTitle').textContent = isEdit
      ? '✏️ Điền tiền / Sửa nhóm đánh'
      : '+ Thêm nhóm đánh mới';
    document.getElementById('sessionFormId').value = isEdit ? existingSession.id : '';
    document.getElementById('sessionDateInput').value = isEdit
      ? existingSession.date
      : new Date().toISOString().slice(0, 10);
    document.getElementById('sessionTargetCountInput').value =
      isEdit && existingSession.targetCount ? existingSession.targetCount : '';
    document.getElementById('sessionTitleInput').value = isEdit ? existingSession.title : '';
    document.getElementById('sessionNoteInput').value = isEdit ? existingSession.note || '' : '';

    if (isEdit) {
      draftEditorItems = existingSession.items.map((item) => ({
        id: item.id,
        name: item.name,
        amount: Number(item.amount) || 0,
        splitMode: item.splitMode === 'fixed' ? 'fixed' : 'auto',
        customHeadcount: item.customHeadcount || 4,
        participantIds: [...(item.participantIds || [])],
      }));
    } else {
      draftEditorItems = [
        { name: 'Tiền buổi đánh', amount: 0, splitMode: 'auto', customHeadcount: 8, participantIds: [] },
        { name: 'Tiền nước', amount: 0, splitMode: 'auto', customHeadcount: 6, participantIds: [] },
        { name: 'Tiền ăn sau buổi đánh', amount: 0, splitMode: 'auto', customHeadcount: 4, participantIds: [] },
      ];
    }

    renderSessionItemsEditor();
    openModal('sessionModal');
  }

  function renderSessionItemsEditor() {
    const container = document.getElementById('sessionItemsEditor');
    const members = appState.data.members || [];

    container.innerHTML = draftEditorItems
      .map((item, idx) => {
        const pillsHtml = members
          .map((m) => {
            const checked = item.participantIds.includes(m.id);
            return `
              <label class="pill-toggle ${checked ? 'selected' : ''}">
                <input type="checkbox" data-editor-member="${idx}" value="${escapeHtml(m.id)}" ${checked ? 'checked' : ''} />
                <span>${escapeHtml(m.name)}</span>
              </label>
            `;
          })
          .join('');

        return `
          <div class="editor-item-row" data-editor-idx="${idx}">
            <div class="editor-item-fields">
              <div>
                <label class="label">Tên mục</label>
                <input class="input" type="text" data-editor-field="name" data-idx="${idx}" value="${escapeHtml(item.name)}" placeholder="VD: Tiền sân, Tiền nước..." required />
              </div>
              <div>
                <label class="label">Số tiền (VNĐ)</label>
                <input class="input" type="number" min="0" step="1000" data-editor-field="amount" data-idx="${idx}" value="${Number(item.amount) || 0}" />
              </div>
              <div>
                <label class="label">Cách chia người</label>
                <select class="input" data-editor-field="splitMode" data-idx="${idx}">
                  <option value="auto" ${item.splitMode === 'auto' ? 'selected' : ''}>Theo số người tick</option>
                  <option value="fixed" ${item.splitMode === 'fixed' ? 'selected' : ''}>Số lượng riêng</option>
                </select>
              </div>
              <div>
                <label class="label">${item.splitMode === 'fixed' ? 'Số lượng' : 'Đã tick'}</label>
                ${
                  item.splitMode === 'fixed'
                    ? `<input class="input" type="number" min="1" max="200" data-editor-field="customHeadcount" data-idx="${idx}" value="${item.customHeadcount || 4}" />`
                    : `<input class="input" type="text" value="${item.participantIds.length} người" disabled />`
                }
              </div>
              <div>
                <button class="btn btn-sm btn-danger-soft" type="button" data-editor-remove="${idx}" ${draftEditorItems.length <= 1 ? 'disabled' : ''}>Xoá</button>
              </div>
            </div>
            <div class="editor-item-members">
              <span class="text-muted-sm">Chọn sẵn người cho mục này (hoặc bỏ trống để tự add sau):</span>
              <div class="editor-member-pills">
                ${pillsHtml || '<span class="text-muted-sm">Chưa có thành viên nào</span>'}
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    updateSessionFormTotalPreview();
  }

  function updateSessionFormTotalPreview() {
    const total = draftEditorItems.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);
    document.getElementById('sessionFormTotalPreview').textContent = formatVnd(total);
  }

  // Item Picker Modal (+ Thêm người vào mục này)
  function openItemPickerModal(sessionId, itemId) {
    const session = appState.data.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const item = session.items.find((i) => i.id === itemId);
    if (!item) return;

    appState.activePicker = {
      sessionId,
      itemId,
      initialIds: new Set(item.participantIds || []),
      selectedIds: new Set(item.participantIds || []),
    };

    document.getElementById('itemPickerTitle').textContent = `+ Chọn người cho: ${item.name}`;
    document.getElementById('itemPickerSubtitle').textContent = `${session.title} • ${formatDateVi(session.date)} • ${formatVnd(item.amount)}`;
    document.getElementById('pickerSearch').value = '';
    document.getElementById('pickerQuickMemberName').value = '';
    renderItemPickerBody();
    openModal('itemPickerModal');
  }

  function renderItemPickerBody() {
    if (!appState.activePicker) return;
    const { sessionId, itemId, initialIds, selectedIds } = appState.activePicker;
    const session = appState.data.sessions.find((s) => s.id === sessionId);
    const item = session ? session.items.find((i) => i.id === itemId) : null;
    if (!item) return;

    const noticeEl = document.getElementById('pickerNotice');
    noticeEl.innerHTML = appState.isHost
      ? 'Bạn đang ở quyền <strong>HOST</strong>: có thể tick thêm hoặc bỏ chọn thành viên.'
      : 'Chế độ <strong>Người tự đăng kí</strong>: bạn có thể tick thêm tên mới vào mục này. Người đã đăng ký trước đó sẽ bị khoá (<span class="text-danger-soft">LIÊN HỆ RIÊNG NAM ĐỂ XOÁ</span>).';

    const query = document.getElementById('pickerSearch').value.trim().toLowerCase();
    const members = (appState.data.members || []).filter((m) =>
      !query || m.name.toLowerCase().includes(query)
    );

    const listEl = document.getElementById('itemPickerList');
    if (members.length === 0) {
      listEl.innerHTML = '<p class="text-muted-sm">Không tìm thấy thành viên phù hợp. Hãy thêm tên mới ở ô phía trên.</p>';
      return;
    }

    listEl.innerHTML = members
      .map((m) => {
        const isExisting = initialIds.has(m.id);
        const isSelected = selectedIds.has(m.id);
        const locked = !appState.isHost && isExisting;

        return `
          <label class="picker-option ${isSelected ? 'is-selected' : ''} ${locked ? 'is-locked' : ''}" data-picker-member="${escapeHtml(m.id)}" data-locked="${locked ? '1' : '0'}">
            <span class="picker-option-left">
              <input type="checkbox" value="${escapeHtml(m.id)}" ${isSelected ? 'checked' : ''} ${locked ? 'disabled' : ''} />
              <span>${escapeHtml(m.name)}</span>
            </span>
            <span>${locked ? '🔒' : isSelected ? '✓' : ''}</span>
          </label>
        `;
      })
      .join('');
  }

  // Quick Register Modal (Tự đăng ký tên vào buổi)
  function openQuickRegisterModal(sessionId) {
    const session = appState.data.sessions.find((s) => s.id === sessionId);
    if (!session) return;

    appState.activeQuickReg = {
      sessionId,
      selectedMemberIds: new Set(),
      selectedItemIds: new Set(session.items.map((i) => i.id)),
    };

    document.getElementById('quickRegisterSubtitle').textContent = `${session.title} • ${formatDateVi(session.date)}`;
    document.getElementById('qrQuickMemberName').value = '';
    renderQuickRegisterBody();
    openModal('quickRegisterModal');
  }

  function renderQuickRegisterBody() {
    if (!appState.activeQuickReg) return;
    const { sessionId, selectedMemberIds, selectedItemIds } = appState.activeQuickReg;
    const session = appState.data.sessions.find((s) => s.id === sessionId);
    if (!session) return;

    const membersContainer = document.getElementById('quickRegMembersList');
    membersContainer.innerHTML = (appState.data.members || [])
      .map((m) => {
        const selected = selectedMemberIds.has(m.id);
        return `
          <label class="pill-toggle ${selected ? 'selected' : ''}">
            <input type="checkbox" data-qr-member="${escapeHtml(m.id)}" ${selected ? 'checked' : ''} />
            <span>${escapeHtml(m.name)}</span>
          </label>
        `;
      })
      .join('');

    const itemsContainer = document.getElementById('quickRegItemsList');
    itemsContainer.innerHTML = (session.items || [])
      .map((item) => {
        const checked = selectedItemIds.has(item.id);
        const stats = getItemSplitStats(item);
        return `
          <label class="quick-item-option">
            <span style="display:flex;align-items:center;gap:8px;">
              <input type="checkbox" data-qr-item="${escapeHtml(item.id)}" ${checked ? 'checked' : ''} />
              <strong>${escapeHtml(item.name)}</strong>
            </span>
            <span class="text-muted-sm">${formatVnd(item.amount)} (${stats.registeredCount} người)</span>
          </label>
        `;
      })
      .join('');
  }

  // Payment & VietQR Modal
  function openPaymentModal(sessionId, preselectMemberId = null) {
    const session = appState.data.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const membersMap = new Map(appState.data.members.map((m) => [m.id, m]));
    const acc = computeSessionAccounting(session, membersMap);

    const selected = new Set();
    if (preselectMemberId) {
      const targetRow = acc.rows.find((r) => r.memberId === preselectMemberId);
      if (targetRow && targetRow.selectableRemaining > 0) {
        selected.add(preselectMemberId);
      }
    }
    if (selected.size === 0) {
      const firstUnpaid = acc.rows.find((r) => r.selectableRemaining > 0);
      if (firstUnpaid) selected.add(firstUnpaid.memberId);
    }

    const defaultTab =
      !appState.data.settings.accountNo && appState.data.settings.hostQrImage ? 'hostqr' : 'vietqr';

    appState.activePayment = {
      sessionId,
      selectedMemberIds: selected,
      activeTab: defaultTab,
      payerEdited: false,
      titleEdited: false,
      viewMode: 'form',
      pendingBatchId: null,
      lastSubmitted: null,
    };

    document.getElementById('paymentModalSubtitle').textContent = `${session.title} • ${formatDateVi(session.date)}`;
    document.getElementById('paymentNoteInput').value = '';
    syncPayerInputFromSelection();
    renderPaymentModalBody();
    openModal('paymentModal');
  }

  function syncPayerInputFromSelection() {
    if (!appState.activePayment) return;
    const session = appState.data.sessions.find((s) => s.id === appState.activePayment.sessionId);
    const membersMap = new Map(appState.data.members.map((m) => [m.id, m]));
    const names = Array.from(appState.activePayment.selectedMemberIds)
      .map((id) => (membersMap.get(id) || {}).name)
      .filter(Boolean);
    if (!appState.activePayment.payerEdited) {
      document.getElementById('payerNameInput').value = names.join(', ');
    }
    if (!appState.activePayment.titleEdited && session) {
      const payer = document.getElementById('payerNameInput').value.trim();
      const dateStr = formatDateVi(session.date);
      document.getElementById('paymentTitleInput').value = payer ? `${payer} ${dateStr}` : dateStr;
    }
  }

  function renderPaymentModalBody() {
    if (!appState.activePayment) return;
    const { sessionId, selectedMemberIds, activeTab, viewMode } = appState.activePayment;
    const session = appState.data.sessions.find((s) => s.id === sessionId);
    if (!session) return;

    const membersMap = new Map(appState.data.members.map((m) => [m.id, m]));
    const acc = computeSessionAccounting(session, membersMap);

    const formView = document.getElementById('paymentFormView');
    const statusView = document.getElementById('paymentStatusView');
    const bannerEl = document.getElementById('paymentForBanner');
    const bannerNamesEl = document.getElementById('paymentForBannerNames');

    if (viewMode === 'status' && appState.activePayment.lastSubmitted) {
      formView.classList.add('hidden');
      statusView.classList.remove('hidden');
      bannerEl.classList.remove('hidden');
      renderPaymentStatusView(session);
      return;
    }

    formView.classList.remove('hidden');
    statusView.classList.add('hidden');
    bannerEl.classList.remove('hidden');

    const payForList = document.getElementById('payForList');
    if (acc.rows.length === 0) {
      payForList.innerHTML = '<p class="text-muted-sm">Chưa có thành viên nào trong buổi này.</p>';
    } else {
      payForList.innerHTML = acc.rows
        .map((row) => {
          const isFullyCovered = row.selectableRemaining <= 0;
          const isSelected = !isFullyCovered && selectedMemberIds.has(row.memberId);
          const itemSummary = row.breakdown
            .map((b) => `${b.itemName} ${formatVnd(b.perPerson)}`)
            .join(' + ');

          let badge = `<span class="pill pill-unpaid">Thiếu ${formatVnd(row.selectableRemaining)}</span>`;
          if (row.remaining <= 0) {
            badge = '<span class="pill pill-paid">✓ Đã đủ</span>';
          } else if (row.pendingPaid > 0 && row.selectableRemaining <= 0) {
            badge = `<span class="pill pill-partial">⏳ Chờ nhận ${formatVnd(row.pendingPaid)}</span>`;
          }

          return `
            <label class="pay-for-row ${isSelected ? 'selected' : ''}" style="${isFullyCovered ? 'opacity:0.65;cursor:not-allowed;' : ''}">
              <div class="pay-for-left">
                <input type="checkbox" data-pay-member="${escapeHtml(row.memberId)}" ${isSelected ? 'checked' : ''} ${isFullyCovered ? 'disabled' : ''} />
                <div>
                  <strong>${escapeHtml(row.name)}</strong>
                  <div class="pay-for-meta">${escapeHtml(itemSummary || 'Chưa có mục')}</div>
                </div>
              </div>
              <div class="pay-for-amount">
                <div>${badge}</div>
              </div>
            </label>
          `;
        })
        .join('');
    }

    const selectedRows = acc.rows.filter((r) => r.selectableRemaining > 0 && selectedMemberIds.has(r.memberId));
    const finalAmount = selectedRows.reduce((sum, r) => sum + r.selectableRemaining, 0);
    const selectedNameList = selectedRows.map((r) => r.name);

    bannerNamesEl.textContent =
      selectedNameList.length > 0
        ? `${selectedNameList.join(', ')} (${formatVnd(finalAmount)})`
        : 'Chưa chọn người nào';

    const verifyMode = appState.data.settings.paymentVerifyMode || 'host_confirm';
    const isInstantMode = appState.isHost || verifyMode === 'instant';

    document.getElementById('paymentTotalAmount').textContent = formatVnd(finalAmount);
    document.getElementById('btnConfirmPayment').textContent =
      finalAmount > 0
        ? isInstantMode
          ? `✅ Xác nhận đã thanh toán (${formatVnd(finalAmount)})`
          : `📤 Tôi đã chuyển khoản (${formatVnd(finalAmount)})`
        : '📤 Tôi đã chuyển khoản';

    document.getElementById('paymentConfirmHint').textContent = isInstantMode
      ? 'Chế độ xác nhận ngay đang bật.'
      : 'Sau khi chuyển khoản, hệ thống sẽ kiểm tra & chỉ báo Thành công khi tài khoản đã nhận tiền.';

    const selectedNames = selectedRows.map((r) => `${r.name} (${formatVnd(r.selectableRemaining)})`);
    document.getElementById('paymentSelectedBreakdown').textContent =
      selectedNames.length > 0
        ? `Thanh toán cho: ${selectedNames.join(', ')}`
        : 'Hãy chọn ít nhất 1 người chưa đóng ở mục Thanh toán cho.';

    const payerName = document.getElementById('payerNameInput').value.trim() || selectedNameList.join(', ');
    const rawTitle = document.getElementById('paymentTitleInput').value.trim() || `${payerName} ${formatDateVi(session.date)}`.trim();
    const transferContent = stripVietnameseAccents(rawTitle).slice(0, 50);

    // Tabs
    document.getElementById('tabVietQr').classList.toggle('active', activeTab === 'vietqr');
    document.getElementById('tabHostQr').classList.toggle('active', activeTab === 'hostqr');
    document.getElementById('vietQrPanel').classList.toggle('hidden', activeTab !== 'vietqr');
    document.getElementById('hostQrPanel').classList.toggle('hidden', activeTab !== 'hostqr');

    // VietQR Panel
    const settings = appState.data.settings;
    const vietQrImageWrap = document.getElementById('vietQrImageWrap');
    const vietQrDetails = document.getElementById('vietQrDetails');

    if (settings.bankId && settings.accountNo) {
      const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(settings.bankId)}-${encodeURIComponent(settings.accountNo)}-${encodeURIComponent(settings.qrTemplate || 'compact2')}.png?amount=${Math.max(0, Math.round(finalAmount))}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(stripVietnameseAccents(settings.accountName || ''))}`;
      vietQrImageWrap.innerHTML = `
        <img id="liveVietQrImg" src="${qrUrl}" alt="Mã VietQR thanh toán" />
        <div class="qr-actions-row">
          <a class="btn btn-xs btn-secondary" href="${qrUrl}" download="vietqr-caulong.png" target="_blank" rel="noopener">📥 Lưu / Mở ảnh QR</a>
        </div>
        <p class="text-muted-sm">Quét bằng app Ngân hàng bất kỳ — tự điền sẵn số tiền &amp; tiêu đề.</p>
      `;
      const img = document.getElementById('liveVietQrImg');
      if (img) {
        img.onerror = () => {
          vietQrImageWrap.innerHTML = `
            <div class="qr-placeholder">
              Không tải được ảnh VietQR (có thể đang ngoại tuyến hoặc sai số tài khoản). Bạn vẫn có thể copy thông tin bên dưới hoặc chuyển sang tab <strong>Ảnh QR của Host</strong>.
            </div>
          `;
        };
      }
    } else {
      vietQrImageWrap.innerHTML = `
        <div class="qr-placeholder">
          <strong>Chưa cấu hình tài khoản VietQR</strong>
          <p class="text-muted-sm">HOST hãy bấm <strong>🔐 HOST &rarr; ⚙️ Cài đặt QR &amp; HOST</strong> để chọn ngân hàng và số tài khoản (hoặc tải ảnh QR riêng lên).</p>
        </div>
      `;
    }

    const bankObj = (window.VIETQR_BANKS || []).find((b) => b.id === settings.bankId);
    const bankDisplay = settings.bankName || (bankObj ? bankObj.name : settings.bankId || 'Chưa cấu hình');

    vietQrDetails.innerHTML = `
      <div class="bank-info-row"><span>Ngân hàng:</span><strong>${escapeHtml(bankDisplay)}</strong></div>
      <div class="bank-info-row">
        <span>Số tài khoản:</span>
        <span>
          <strong>${escapeHtml(settings.accountNo || 'Chưa có')}</strong>
          ${settings.accountNo ? `<button class="btn btn-xs btn-outline" type="button" data-copy="${escapeHtml(settings.accountNo)}" data-copy-label="STK">Copy</button>` : ''}
        </span>
      </div>
      <div class="bank-info-row"><span>Chủ tài khoản:</span><strong>${escapeHtml(settings.accountName || 'NGUYEN THANH NAM')}</strong></div>
      <div class="bank-info-row">
        <span>Số tiền:</span>
        <span>
          <strong style="color:var(--primary)">${formatVnd(finalAmount)}</strong>
          <button class="btn btn-xs btn-outline" type="button" data-copy="${Math.round(finalAmount)}" data-copy-label="số tiền">Copy</button>
        </span>
      </div>
      <div class="bank-info-row">
        <span>Tiêu đề / Nội dung CK:</span>
        <span>
          <strong>${escapeHtml(transferContent || 'Cau long')}</strong>
          <button class="btn btn-xs btn-outline" type="button" data-copy="${escapeHtml(transferContent)}" data-copy-label="nội dung CK">Copy</button>
        </span>
      </div>
    `;

    // Host QR Image Panel
    const hostQrImageWrap = document.getElementById('hostQrImageWrap');
    const hostQrDetails = document.getElementById('hostQrDetails');
    if (settings.hostQrImage) {
      hostQrImageWrap.innerHTML = `
        <img src="${escapeHtml(settings.hostQrImage)}" alt="Ảnh QR của Host" />
        <div class="qr-actions-row">
          <a class="btn btn-xs btn-secondary" href="${escapeHtml(settings.hostQrImage)}" download="qr-host.png" target="_blank" rel="noopener">📥 Lưu ảnh QR</a>
        </div>
        <p class="text-muted-sm">Ảnh QR do HOST tải lên. Vui lòng nhập đúng số tiền &amp; tiêu đề bên dưới.</p>
      `;
    } else {
      hostQrImageWrap.innerHTML = `
        <div class="qr-placeholder">
          <strong>HOST chưa tải ảnh QR riêng lên</strong>
          <p class="text-muted-sm">Nam có thể vào <strong>HOST &rarr; ⚙️ Cài đặt QR &amp; HOST</strong> để tải ảnh QR lên sau.</p>
        </div>
      `;
    }
    hostQrDetails.innerHTML = vietQrDetails.innerHTML;
  }

  function renderPaymentStatusView(session) {
    const info = appState.activePayment.lastSubmitted;
    if (!info) return;

    const matchingPayments = (session.payments || []).filter(
      (p) => (p.batchId || p.id) === info.batchId
    );
    const liveStatus =
      matchingPayments.length > 0
        ? matchingPayments.every((p) => p.status !== 'pending')
          ? 'confirmed'
          : 'pending'
        : info.status;

    const card = document.getElementById('paymentStatusCard');
    const iconEl = document.getElementById('paymentStatusIcon');
    const titleEl = document.getElementById('paymentStatusTitle');
    const descEl = document.getElementById('paymentStatusDesc');
    const detailsEl = document.getElementById('paymentStatusDetails');
    const bannerNamesEl = document.getElementById('paymentForBannerNames');
    const hostConfirmBtn = document.getElementById('btnHostConfirmNow');

    bannerNamesEl.textContent = `${info.paidForNames.join(', ')} (${formatVnd(info.totalAmount)})`;

    if (liveStatus === 'confirmed') {
      card.className = 'payment-status-card status-confirmed';
      iconEl.textContent = '🎉';
      titleEl.textContent = 'Đã nhận tiền thành công!';
      descEl.textContent =
        'Giao dịch đã được xác nhận nhận tiền. Trạng thái của các thành viên đã cập nhật thành Đã đóng.';
      hostConfirmBtn.classList.add('hidden');
    } else {
      card.className = 'payment-status-card status-pending';
      iconEl.textContent = '⏳';
      titleEl.textContent = 'Đang chờ xác nhận đã nhận tiền...';
      descEl.textContent =
        'Hệ thống chưa báo thành công ngay để đảm bảo tiền đã về tài khoản. Màn hình này sẽ tự động cập nhật ngay khi Webhook ngân hàng hoặc HOST xác nhận đã nhận tiền.';
      hostConfirmBtn.classList.toggle('hidden', !appState.isHost);
    }

    detailsEl.innerHTML = `
      <div class="bank-info-row"><span>Thanh toán cho:</span><strong>${escapeHtml(info.paidForNames.join(', '))}</strong></div>
      <div class="bank-info-row"><span>Tiêu đề giao dịch:</span><strong>${escapeHtml(info.title)}</strong></div>
      ${info.refCode ? `<div class="bank-info-row"><span>Mã đối chiếu:</span><strong>${escapeHtml(info.refCode)}</strong></div>` : ''}
      <div class="bank-info-row"><span>Số tiền:</span><strong style="color:var(--primary)">${formatVnd(info.totalAmount)}</strong></div>
      <div class="bank-info-row"><span>Trạng thái:</span><strong>${liveStatus === 'confirmed' ? '✓ Thành công' : '⏳ Chờ nhận tiền'}</strong></div>
    `;
  }

  // Settings Modal (HOST)
  function openSettingsModal() {
    if (!requireHostOrPrompt()) return;
    const s = appState.data.settings;
    document.getElementById('settingClubName').value = s.clubName || '';

    const bankSelect = document.getElementById('settingBankId');
    const bankOptions = ['<option value="">-- Chọn ngân hàng VietQR --</option>'].concat(
      (window.VIETQR_BANKS || []).map(
        (b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.code)} - ${escapeHtml(b.name)}</option>`
      )
    );
    bankSelect.innerHTML = bankOptions.join('');
    bankSelect.value = s.bankId || '';

    document.getElementById('settingAccountNo').value = s.accountNo || '';
    document.getElementById('settingAccountName').value = s.accountName || 'NGUYEN THANH NAM';
    document.getElementById('settingQrTemplate').value = s.qrTemplate || 'compact2';
    document.getElementById('settingVerifyMode').value = s.paymentVerifyMode || 'host_confirm';
    const webhookUrl = `${window.location.origin}/api/webhooks/bank-transfer`;
    document.getElementById('settingWebhookUrl').textContent = webhookUrl;
    document.getElementById('settingWebhookSecret').textContent = s.webhookSecret || '(Chỉ khả dụng khi chạy server)';
    document.getElementById('settingNewPassword').value = '';
    document.getElementById('settingQrFileInput').value = '';

    renderSettingsQrPreview(s.hostQrImage);
    openModal('settingsModal');
  }

  function renderSettingsQrPreview(src) {
    const preview = document.getElementById('settingQrPreview');
    if (src) {
      preview.innerHTML = `<img src="${escapeHtml(src)}" alt="Preview QR Host" />`;
    } else {
      preview.textContent = 'Chưa có ảnh QR';
    }
  }

  function openDebtOverviewModal() {
    const summary = computeGlobalSummary();
    const rows = Array.from(summary.memberTotals.values()).sort(
      (a, b) => b.totalRemaining - a.totalRemaining || a.name.localeCompare(b.name, 'vi')
    );

    const body = document.getElementById('debtOverviewBody');
    body.innerHTML = `
      <div class="summary-kpi-grid" style="margin-bottom:12px;">
        <div class="summary-kpi">
          <span class="kpi-label">Tổng số buổi đã đánh</span>
          <strong class="kpi-value">${summary.totalSessions} buổi</strong>
        </div>
        <div class="summary-kpi">
          <span class="kpi-label">Tổng tiền đã chia</span>
          <strong class="kpi-value kpi-primary">${formatVnd(summary.totalDivided)}</strong>
        </div>
      </div>
      <div class="split-table-wrap">
        <table class="split-table">
          <thead>
            <tr>
              <th>Thành viên</th>
              <th>Tổng phải đóng</th>
              <th>Đã đóng</th>
              <th>Còn thiếu</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r) => `
                  <tr>
                    <td><strong>${escapeHtml(r.name)}</strong></td>
                    <td>${formatVnd(r.totalOwed)}</td>
                    <td>${formatVnd(r.totalPaid)}</td>
                    <td>
                      <span class="pill ${r.totalRemaining > 0 ? 'pill-unpaid' : 'pill-paid'}">
                        ${r.totalRemaining > 0 ? formatVnd(r.totalRemaining) : 'Đã đủ'}
                      </span>
                    </td>
                  </tr>
                `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    openModal('debtOverviewModal');
  }

  // ---------- Event Binding ----------

  function bindEvents() {
    // Generic modal close
    document.addEventListener('click', (e) => {
      const closeTarget = e.target.closest('[data-close-modal]');
      if (closeTarget) {
        closeModal(closeTarget.getAttribute('data-close-modal'));
        return;
      }

      const copyTarget = e.target.closest('[data-copy]');
      if (copyTarget) {
        copyToClipboard(copyTarget.getAttribute('data-copy'), copyTarget.getAttribute('data-copy-label') || '');
        return;
      }

      const actionTarget = e.target.closest('[data-action]');
      if (!actionTarget) return;
      handleDelegatedAction(actionTarget);
    });

    // Top corner HOST auth buttons
    document.getElementById('btnSwitchHost').addEventListener('click', openHostLoginModal);
    document.getElementById('btnRestrictedSwitchHost').addEventListener('click', () => {
      closeModal('restrictedDeleteModal');
      openHostLoginModal();
    });

    document.getElementById('btnLogoutHost').addEventListener('click', () => {
      appState.isHost = false;
      appState.hostUsername = null;
      appState.token = '';
      sessionStorage.removeItem(HOST_TOKEN_KEY);
      renderAll();
      showToast('Đã chuyển về chế độ Người tự đăng kí.', 'info');
    });

    document.getElementById('hostLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('loginUsername').value.trim();
      const password = document.getElementById('loginPassword').value;
      const errEl = document.getElementById('loginError');
      errEl.classList.add('hidden');
      try {
        const res = await apiRequest('/api/auth/login', {
          method: 'POST',
          body: { username, password },
        });
        appState.token = res.token;
        appState.isHost = true;
        appState.hostUsername = res.username;
        sessionStorage.setItem(HOST_TOKEN_KEY, res.token);
        closeModal('hostLoginModal');
        renderAll();
        showToast(`Đăng nhập HOST (${res.username}) thành công!`, 'success');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    // Add New Session triggers
    ['btnAddSessionTop', 'btnBannerNewSession', 'btnToolbarAddSession'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => openSessionModal(null));
    });

    // Host Settings trigger
    document.getElementById('btnHostSettings').addEventListener('click', openSettingsModal);

    // Add Member Form
    document.getElementById('addMemberForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const nameInput = document.getElementById('newMemberName');
      const noteInput = document.getElementById('newMemberNote');
      try {
        const res = await apiRequest('/api/members', {
          method: 'POST',
          body: { name: nameInput.value, note: noteInput.value },
        });
        nameInput.value = '';
        noteInput.value = '';
        applyStatePayload(res);
        showToast(`Đã thêm thành viên "${res.member.name}".`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Filter tabs & Search
    document.querySelectorAll('.filter-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.filter-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        appState.filter = btn.getAttribute('data-filter') || 'all';
        renderSessions();
      });
    });

    document.getElementById('sessionSearchInput').addEventListener('input', (e) => {
      appState.search = e.target.value;
      renderSessions();
    });

    document.getElementById('btnToggleAllSessions').addEventListener('click', () => {
      const sessions = appState.data.sessions || [];
      const anyExpanded = sessions.some((s) => !appState.collapsedSessions.has(s.id));
      if (anyExpanded) {
        sessions.forEach((s) => appState.collapsedSessions.add(s.id));
      } else {
        appState.collapsedSessions.clear();
      }
      saveCollapsedSessions(appState.collapsedSessions);
      renderSessions();
    });

    // Bottom corner summary widget toggle & overview
    document.getElementById('summaryCornerToggle').addEventListener('click', () => {
      appState.cornerCollapsed = !appState.cornerCollapsed;
      document.getElementById('summaryCornerBody').classList.toggle('hidden', appState.cornerCollapsed);
      document.getElementById('btnToggleSummaryCorner').textContent = appState.cornerCollapsed ? '▴' : '▾';
    });

    document.getElementById('btnOpenDebtOverview').addEventListener('click', openDebtOverviewModal);

    // Session Editor Dynamic Items
    document.getElementById('btnAddFormItem').addEventListener('click', () => {
      draftEditorItems.push({
        name: '',
        amount: 0,
        splitMode: 'auto',
        customHeadcount: 4,
        participantIds: [],
      });
      renderSessionItemsEditor();
    });

    const itemsEditor = document.getElementById('sessionItemsEditor');
    itemsEditor.addEventListener('input', (e) => {
      const idx = Number(e.target.getAttribute('data-idx'));
      const field = e.target.getAttribute('data-editor-field');
      if (!Number.isInteger(idx) || !field || !draftEditorItems[idx]) return;
      if (field === 'amount' || field === 'customHeadcount') {
        draftEditorItems[idx][field] = Number(e.target.value) || 0;
        updateSessionFormTotalPreview();
      } else {
        draftEditorItems[idx][field] = e.target.value;
      }
    });

    itemsEditor.addEventListener('change', (e) => {
      const idx = Number(e.target.getAttribute('data-idx'));
      const field = e.target.getAttribute('data-editor-field');
      if (Number.isInteger(idx) && field === 'splitMode' && draftEditorItems[idx]) {
        draftEditorItems[idx].splitMode = e.target.value;
        renderSessionItemsEditor();
        return;
      }

      const memberIdx = e.target.getAttribute('data-editor-member');
      if (memberIdx !== null) {
        const i = Number(memberIdx);
        const mid = e.target.value;
        if (e.target.checked) {
          if (!draftEditorItems[i].participantIds.includes(mid)) {
            draftEditorItems[i].participantIds.push(mid);
          }
        } else {
          draftEditorItems[i].participantIds = draftEditorItems[i].participantIds.filter((id) => id !== mid);
        }
        renderSessionItemsEditor();
      }
    });

    itemsEditor.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-editor-remove]');
      if (removeBtn && draftEditorItems.length > 1) {
        const idx = Number(removeBtn.getAttribute('data-editor-remove'));
        draftEditorItems.splice(idx, 1);
        renderSessionItemsEditor();
      }
    });

    document.getElementById('sessionForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('sessionFormError');
      errEl.classList.add('hidden');

      const sessionId = document.getElementById('sessionFormId').value;
      const payload = {
        date: document.getElementById('sessionDateInput').value,
        targetCount: Number(document.getElementById('sessionTargetCountInput').value) || 0,
        title: document.getElementById('sessionTitleInput').value.trim(),
        note: document.getElementById('sessionNoteInput').value.trim(),
        items: draftEditorItems.filter((i) => i.name.trim()),
      };

      if (payload.items.length === 0) {
        errEl.textContent = 'Vui lòng nhập tên cho ít nhất 1 khoản chi.';
        errEl.classList.remove('hidden');
        return;
      }

      try {
        const res = sessionId
          ? await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'PATCH', body: payload })
          : await apiRequest('/api/sessions', { method: 'POST', body: payload });
        closeModal('sessionModal');
        applyStatePayload(res);
        showToast(sessionId ? 'Đã cập nhật buổi đánh.' : 'Đã thêm nhóm đánh mới!', 'success');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    // Add single expense item modal (HOST)
    document.getElementById('addItemSplitMode').addEventListener('change', (e) => {
      document.getElementById('addItemHeadcountGroup').classList.toggle('hidden', e.target.value !== 'fixed');
    });

    document.getElementById('addItemForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const sessionId = document.getElementById('addItemSessionId').value;
      const payload = {
        name: document.getElementById('addItemName').value.trim(),
        amount: Number(document.getElementById('addItemAmount').value) || 0,
        splitMode: document.getElementById('addItemSplitMode').value,
        customHeadcount: Number(document.getElementById('addItemHeadcount').value) || 4,
        participantIds: [],
      };
      try {
        const res = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/items`, {
          method: 'POST',
          body: payload,
        });
        closeModal('addItemModal');
        applyStatePayload(res);
        showToast(`Đã thêm khoản "${payload.name}".`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Item Picker Modal events
    document.getElementById('pickerSearch').addEventListener('input', renderItemPickerBody);

    document.getElementById('btnPickerQuickAdd').addEventListener('click', async () => {
      const input = document.getElementById('pickerQuickMemberName');
      const name = input.value.trim();
      if (!name) return;
      try {
        const res = await apiRequest('/api/members', { method: 'POST', body: { name } });
        input.value = '';
        if (res.state) appState.data = res.state;
        if (appState.activePicker && res.member) {
          appState.activePicker.selectedIds.add(res.member.id);
        }
        renderAll();
        showToast(`Đã thêm "${res.member.name}" vào danh sách.`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('itemPickerList').addEventListener('click', (e) => {
      const option = e.target.closest('.picker-option');
      if (!option) return;
      if (option.getAttribute('data-locked') === '1') {
        e.preventDefault();
        showRestrictedDelete();
        return;
      }
    });

    document.getElementById('itemPickerList').addEventListener('change', (e) => {
      if (!appState.activePicker || e.target.type !== 'checkbox') return;
      const id = e.target.value;
      if (e.target.checked) {
        appState.activePicker.selectedIds.add(id);
      } else if (appState.isHost || !appState.activePicker.initialIds.has(id)) {
        appState.activePicker.selectedIds.delete(id);
      }
      renderItemPickerBody();
    });

    document.getElementById('btnSaveItemPicker').addEventListener('click', async () => {
      if (!appState.activePicker) return;
      const { sessionId, itemId, initialIds, selectedIds } = appState.activePicker;

      try {
        if (appState.isHost) {
          const session = appState.data.sessions.find((s) => s.id === sessionId);
          const updatedItems = session.items.map((item) =>
            item.id === itemId ? { ...item, participantIds: Array.from(selectedIds) } : item
          );
          const res = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'PATCH',
            body: { items: updatedItems },
          });
          applyStatePayload(res);
        } else {
          const toAdd = Array.from(selectedIds).filter((id) => !initialIds.has(id));
          if (toAdd.length === 0) {
            closeModal('itemPickerModal');
            appState.activePicker = null;
            return;
          }
          const res = await apiRequest(
            `/api/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}/participants`,
            { method: 'POST', body: { memberIds: toAdd } }
          );
          applyStatePayload(res);
        }
        closeModal('itemPickerModal');
        appState.activePicker = null;
        showToast('Đã cập nhật danh sách người tham gia mục này.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Quick Register Modal events
    document.getElementById('btnQrQuickAdd').addEventListener('click', async () => {
      const input = document.getElementById('qrQuickMemberName');
      const name = input.value.trim();
      if (!name) return;
      try {
        const res = await apiRequest('/api/members', { method: 'POST', body: { name } });
        input.value = '';
        if (res.state) appState.data = res.state;
        if (appState.activeQuickReg && res.member) {
          appState.activeQuickReg.selectedMemberIds.add(res.member.id);
        }
        renderAll();
        renderQuickRegisterBody();
        showToast(`Đã thêm "${res.member.name}".`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('quickRegMembersList').addEventListener('change', (e) => {
      if (!appState.activeQuickReg) return;
      const id = e.target.getAttribute('data-qr-member');
      if (!id) return;
      if (e.target.checked) appState.activeQuickReg.selectedMemberIds.add(id);
      else appState.activeQuickReg.selectedMemberIds.delete(id);
      renderQuickRegisterBody();
    });

    document.getElementById('quickRegItemsList').addEventListener('change', (e) => {
      if (!appState.activeQuickReg) return;
      const id = e.target.getAttribute('data-qr-item');
      if (!id) return;
      if (e.target.checked) appState.activeQuickReg.selectedItemIds.add(id);
      else appState.activeQuickReg.selectedItemIds.delete(id);
    });

    document.getElementById('btnSaveQuickRegister').addEventListener('click', async () => {
      if (!appState.activeQuickReg) return;
      const { sessionId, selectedMemberIds, selectedItemIds } = appState.activeQuickReg;
      if (selectedMemberIds.size === 0 || selectedItemIds.size === 0) {
        showToast('Hãy chọn ít nhất 1 tên và 1 mục tham gia.', 'error');
        return;
      }
      try {
        const res = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/register`, {
          method: 'POST',
          body: {
            memberIds: Array.from(selectedMemberIds),
            itemIds: Array.from(selectedItemIds),
          },
        });
        closeModal('quickRegisterModal');
        appState.activeQuickReg = null;
        applyStatePayload(res);
        showToast('Đăng ký tên vào buổi đánh thành công!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Payment Modal events
    document.getElementById('payForList').addEventListener('change', (e) => {
      if (!appState.activePayment) return;
      const id = e.target.getAttribute('data-pay-member');
      if (!id) return;
      if (e.target.checked) appState.activePayment.selectedMemberIds.add(id);
      else appState.activePayment.selectedMemberIds.delete(id);
      syncPayerInputFromSelection();
      renderPaymentModalBody();
    });

    document.getElementById('btnPaySelectAllUnpaid').addEventListener('click', () => {
      if (!appState.activePayment) return;
      const session = appState.data.sessions.find((s) => s.id === appState.activePayment.sessionId);
      if (!session) return;
      const membersMap = new Map(appState.data.members.map((m) => [m.id, m]));
      const acc = computeSessionAccounting(session, membersMap);
      appState.activePayment.selectedMemberIds = new Set(
        acc.rows.filter((r) => r.selectableRemaining > 0).map((r) => r.memberId)
      );
      syncPayerInputFromSelection();
      renderPaymentModalBody();
    });

    document.getElementById('btnPayClearSelection').addEventListener('click', () => {
      if (!appState.activePayment) return;
      appState.activePayment.selectedMemberIds.clear();
      syncPayerInputFromSelection();
      renderPaymentModalBody();
    });

    document.getElementById('payerNameInput').addEventListener('input', () => {
      if (!appState.activePayment) return;
      appState.activePayment.payerEdited = true;
      syncPayerInputFromSelection();
      renderPaymentModalBody();
    });

    document.getElementById('paymentTitleInput').addEventListener('input', () => {
      if (!appState.activePayment) return;
      appState.activePayment.titleEdited = true;
      renderPaymentModalBody();
    });

    document.getElementById('tabVietQr').addEventListener('click', () => {
      if (!appState.activePayment) return;
      appState.activePayment.activeTab = 'vietqr';
      renderPaymentModalBody();
    });

    document.getElementById('tabHostQr').addEventListener('click', () => {
      if (!appState.activePayment) return;
      appState.activePayment.activeTab = 'hostqr';
      renderPaymentModalBody();
    });

    document.getElementById('btnConfirmPayment').addEventListener('click', async () => {
      if (!appState.activePayment) return;
      const { sessionId, selectedMemberIds, activeTab } = appState.activePayment;
      const session = appState.data.sessions.find((s) => s.id === sessionId);
      if (!session) return;
      const membersMap = new Map(appState.data.members.map((m) => [m.id, m]));
      const acc = computeSessionAccounting(session, membersMap);

      const selectedRows = acc.rows.filter(
        (r) => r.selectableRemaining > 0 && selectedMemberIds.has(r.memberId)
      );
      const entries = selectedRows
        .map((r) => ({
          memberId: r.memberId,
          amount: r.selectableRemaining,
        }))
        .filter((e) => e.amount > 0);

      if (entries.length === 0) {
        showToast('Hãy chọn ít nhất 1 người còn số tiền cần thanh toán.', 'error');
        return;
      }

      const payerName = document.getElementById('payerNameInput').value.trim();
      const title = document.getElementById('paymentTitleInput').value.trim();
      const note = document.getElementById('paymentNoteInput').value.trim();
      const totalAmount = entries.reduce((sum, e) => sum + e.amount, 0);
      const paidForNames = selectedRows.map((r) => r.name);

      try {
        const res = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/payments`, {
          method: 'POST',
          body: {
            entries,
            payerName,
            title,
            method: activeTab,
            note,
          },
        });
        appState.activePayment.viewMode = 'status';
        appState.activePayment.pendingBatchId = res.batchId;
        appState.activePayment.lastSubmitted = {
          batchId: res.batchId,
          title: res.title || title,
          refCode: res.refCode || '',
          status: res.status || 'pending',
          paidForNames,
          totalAmount,
        };
        applyStatePayload(res);
        showToast(
          res.status === 'confirmed'
            ? 'Đã nhận tiền thanh toán thành công!'
            : 'Đã gửi thông báo chuyển khoản — đang chờ xác nhận nhận tiền!',
          res.status === 'confirmed' ? 'success' : 'info'
        );
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('btnPayAnother').addEventListener('click', () => {
      if (!appState.activePayment) return;
      openPaymentModal(appState.activePayment.sessionId, null);
    });

    document.getElementById('btnHostConfirmNow').addEventListener('click', async () => {
      if (!appState.activePayment || !appState.activePayment.lastSubmitted) return;
      const { sessionId, lastSubmitted } = appState.activePayment;
      try {
        const res = await apiRequest(
          `/api/sessions/${encodeURIComponent(sessionId)}/payments/batch/${encodeURIComponent(lastSubmitted.batchId)}/confirm`,
          { method: 'POST' }
        );
        applyStatePayload(res);
        showToast('Đã xác nhận nhận tiền thành công!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('btnCopyWebhookUrl').addEventListener('click', () => {
      copyToClipboard(document.getElementById('settingWebhookUrl').textContent, 'Webhook URL');
    });

    document.getElementById('btnCopyWebhookSecret').addEventListener('click', () => {
      copyToClipboard(document.getElementById('settingWebhookSecret').textContent, 'Webhook Secret');
    });

    document.getElementById('btnRegenWebhookSecret').addEventListener('click', async () => {
      try {
        const res = await apiRequest('/api/settings', {
          method: 'PUT',
          body: { regenerateWebhookSecret: true },
        });
        applyStatePayload(res);
        document.getElementById('settingWebhookSecret').textContent =
          appState.data.settings.webhookSecret || '';
        showToast('Đã tạo mã Webhook Secret mới.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Host Settings Form & QR Upload
    document.getElementById('settingQrFileInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const dataUrl = reader.result;
          const res = await apiRequest('/api/settings/qr-image', {
            method: 'POST',
            body: { dataUrl },
          });
          applyStatePayload(res);
          renderSettingsQrPreview(appState.data.settings.hostQrImage);
          showToast('Đã tải ảnh QR của Host lên!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
      reader.readAsDataURL(file);
    });

    document.getElementById('btnClearHostQr').addEventListener('click', async () => {
      try {
        const res = await apiRequest('/api/settings', {
          method: 'PUT',
          body: { clearQrImage: true },
        });
        applyStatePayload(res);
        renderSettingsQrPreview('');
        showToast('Đã xoá ảnh QR hiện tại.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const bankId = document.getElementById('settingBankId').value;
      const bankObj = (window.VIETQR_BANKS || []).find((b) => b.id === bankId);
      const payload = {
        clubName: document.getElementById('settingClubName').value.trim(),
        bankId,
        bankName: bankObj ? bankObj.name : '',
        accountNo: document.getElementById('settingAccountNo').value.trim(),
        accountName: document.getElementById('settingAccountName').value.trim(),
        qrTemplate: document.getElementById('settingQrTemplate').value,
        paymentVerifyMode: document.getElementById('settingVerifyMode').value,
      };
      const newPassword = document.getElementById('settingNewPassword').value;
      if (newPassword) payload.newPassword = newPassword;

      try {
        const res = await apiRequest('/api/settings', {
          method: 'PUT',
          body: payload,
        });
        closeModal('settingsModal');
        applyStatePayload(res);
        showToast('Đã lưu cài đặt VietQR & HOST.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('btnClearAllSessions').addEventListener('click', async () => {
      if (!confirm('Xoá toàn bộ các buổi đánh hiện tại để bắt đầu lại?')) return;
      try {
        const res = await apiRequest('/api/admin/clear-all', { method: 'POST' });
        closeModal('settingsModal');
        applyStatePayload(res);
        showToast('Đã làm sạch danh sách buổi đánh.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  async function handleDelegatedAction(target) {
    const action = target.getAttribute('data-action');
    const sessionId = target.getAttribute('data-session-id');
    const itemId = target.getAttribute('data-item-id');
    const memberId = target.getAttribute('data-member-id');

    if (action === 'toggle-session-collapse') {
      if (appState.collapsedSessions.has(sessionId)) {
        appState.collapsedSessions.delete(sessionId);
      } else {
        appState.collapsedSessions.add(sessionId);
      }
      saveCollapsedSessions(appState.collapsedSessions);
      renderSessions();
      return;
    }

    if (action === 'confirm-payment-batch') {
      if (!requireHostOrPrompt('Chỉ HOST mới có thể xác nhận đã nhận tiền.')) return;
      const batchId = target.getAttribute('data-batch-id');
      try {
        const res = await apiRequest(
          `/api/sessions/${encodeURIComponent(sessionId)}/payments/batch/${encodeURIComponent(batchId)}/confirm`,
          { method: 'POST' }
        );
        applyStatePayload(res);
        showToast('Đã xác nhận nhận tiền thành công!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    if (action === 'restricted-delete') {
      showRestrictedDelete();
      return;
    }

    if (action === 'delete-member') {
      if (!requireHostOrPrompt()) return;
      const id = target.getAttribute('data-id');
      if (!confirm('Xoá thành viên này khỏi danh sách chung và các buổi?')) return;
      try {
        const res = await apiRequest(`/api/members/${encodeURIComponent(id)}`, { method: 'DELETE' });
        applyStatePayload(res);
        showToast('Đã xoá thành viên.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    if (action === 'edit-session') {
      const session = appState.data.sessions.find((s) => s.id === sessionId);
      if (session) openSessionModal(session);
      return;
    }

    if (action === 'delete-session') {
      if (!requireHostOrPrompt()) return;
      if (!confirm('Bạn chắc chắn muốn xoá buổi đánh này?')) return;
      try {
        const res = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
        applyStatePayload(res);
        showToast('Đã xoá buổi đánh.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    if (action === 'add-item') {
      if (!requireHostOrPrompt()) return;
      document.getElementById('addItemSessionId').value = sessionId;
      document.getElementById('addItemForm').reset();
      document.getElementById('addItemHeadcountGroup').classList.add('hidden');
      openModal('addItemModal');
      return;
    }

    if (action === 'delete-item') {
      if (!requireHostOrPrompt()) return;
      if (!confirm('Xoá khoản chi tiêu này khỏi buổi đánh?')) return;
      try {
        const res = await apiRequest(
          `/api/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}`,
          { method: 'DELETE' }
        );
        applyStatePayload(res);
        showToast('Đã xoá khoản chi.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    if (action === 'remove-participant') {
      if (!appState.isHost) {
        showRestrictedDelete();
        return;
      }
      try {
        const res = await apiRequest(
          `/api/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}/participants/${encodeURIComponent(memberId)}`,
          { method: 'DELETE' }
        );
        applyStatePayload(res);
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    if (action === 'open-item-picker') {
      openItemPickerModal(sessionId, itemId);
      return;
    }

    if (action === 'open-quick-register') {
      openQuickRegisterModal(sessionId);
      return;
    }

    if (action === 'open-payment') {
      openPaymentModal(sessionId, null);
      return;
    }

    if (action === 'open-payment-member') {
      openPaymentModal(sessionId, memberId);
      return;
    }

    if (action === 'delete-payment') {
      if (!appState.isHost) {
        showRestrictedDelete();
        return;
      }
      const paymentId = target.getAttribute('data-payment-id');
      if (!confirm('Huỷ / xoá ghi nhận thanh toán này?')) return;
      try {
        const res = await apiRequest(
          `/api/sessions/${encodeURIComponent(sessionId)}/payments/${encodeURIComponent(paymentId)}`,
          { method: 'DELETE' }
        );
        applyStatePayload(res);
        showToast('Đã xoá giao dịch thanh toán.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  }

  // ---------- Bootstrap ----------
  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    await refreshState();
    connectLiveEvents();
  });
})();
