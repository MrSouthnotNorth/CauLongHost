const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_HOST_USERNAME = 'NguyenThanhNam';
const DEFAULT_HOST_PASSWORD = 'Tn20122007';
const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8MB for QR image uploads

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('scrypt:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function createInitialData() {
  const today = new Date().toISOString().slice(0, 10);
  const todayVi = today.split('-').reverse().join('/');
  const m1 = 'm_nam';
  const m2 = 'm_minh';
  const m3 = 'm_hung';
  const m4 = 'm_tuan';
  const m5 = 'm_linh';
  const m6 = 'm_khanh';

  return {
    settings: {
      clubName: 'Nhóm Cầu Lông Chung',
      hostUsername: DEFAULT_HOST_USERNAME,
      hostPasswordHash: hashPassword(DEFAULT_HOST_PASSWORD),
      authSecret: crypto.randomBytes(32).toString('hex'),
      webhookSecret: crypto.randomBytes(12).toString('hex'),
      paymentVerifyMode: 'host_confirm', // 'host_confirm' | 'auto_webhook' | 'instant'
      bankId: '',
      bankName: '',
      accountNo: '',
      accountName: 'NGUYEN THANH NAM',
      qrTemplate: 'compact2',
      hostQrImage: '',
      contactMessage: 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ',
      isSampleData: true,
    },
    members: [
      { id: m1, name: 'Nam (Host)', note: 'Chủ nhóm', createdAt: new Date().toISOString() },
      { id: m2, name: 'Minh', note: '', createdAt: new Date().toISOString() },
      { id: m3, name: 'Hùng', note: '', createdAt: new Date().toISOString() },
      { id: m4, name: 'Tuấn', note: '', createdAt: new Date().toISOString() },
      { id: m5, name: 'Linh', note: '', createdAt: new Date().toISOString() },
      { id: m6, name: 'Khánh', note: '', createdAt: new Date().toISOString() },
    ],
    sessions: [
      {
        id: 's_sample_1',
        title: 'Buổi cầu lông mẫu (Sân 2 • 19h-21h)',
        date: today,
        targetCount: 6,
        note: 'Dữ liệu mẫu để test thử — HOST có thể sửa hoặc xoá bất cứ lúc nào.',
        createdAt: new Date().toISOString(),
        items: [
          {
            id: 'i_sample_1',
            name: 'Tiền buổi đánh',
            amount: 240000,
            splitMode: 'auto',
            customHeadcount: 6,
            participantIds: [m1, m2, m3, m4, m5, m6],
          },
          {
            id: 'i_sample_2',
            name: 'Tiền nước',
            amount: 50000,
            splitMode: 'auto',
            customHeadcount: 5,
            participantIds: [m1, m2, m3, m4, m5],
          },
          {
            id: 'i_sample_3',
            name: 'Tiền ăn sau buổi đánh',
            amount: 300000,
            splitMode: 'auto',
            customHeadcount: 3,
            participantIds: [m1, m2, m3],
          },
        ],
        payments: [
          {
            id: 'p_sample_1',
            batchId: 'b_sample_1',
            refCode: 'CL0001',
            title: `Nam ${todayVi}`,
            memberId: m1,
            amount: 150000,
            payerName: 'Nam',
            paidForNames: ['Nam (Host)'],
            method: 'vietqr',
            status: 'confirmed',
            confirmedBy: 'host',
            confirmedAt: new Date().toISOString(),
            note: 'Đã đóng mẫu',
            createdAt: new Date().toISOString(),
          },
        ],
      },
    ],
  };
}

function sanitizePublicState(db, includeHostSecrets = false) {
  const { hostPasswordHash, authSecret, webhookSecret, ...publicSettings } = db.settings;
  if (includeHostSecrets) {
    publicSettings.webhookSecret = webhookSecret;
  }
  return {
    settings: publicSettings,
    members: db.members,
    sessions: db.sessions,
  };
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

function formatDateVi(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizePositiveInt(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.round(num);
}

function normalizeItem(rawItem, validMemberIds) {
  const name = normalizeText(rawItem?.name);
  if (!name) return null;
  const amount = normalizePositiveInt(rawItem?.amount, 0);
  const splitMode = rawItem?.splitMode === 'fixed' ? 'fixed' : 'auto';
  const customHeadcount = Math.max(1, normalizePositiveInt(rawItem?.customHeadcount, 1));
  const rawParticipants = Array.isArray(rawItem?.participantIds) ? rawItem.participantIds : [];
  const participantIds = [...new Set(rawParticipants.filter((id) => validMemberIds.has(id)))];

  return {
    id: normalizeText(rawItem?.id) || makeId('i'),
    name,
    amount,
    splitMode,
    customHeadcount,
    participantIds,
  };
}

function createApp(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const publicDir = options.publicDir || path.join(rootDir, 'public');
  const dataFile = options.dataFile || path.join(rootDir, 'data', 'db.json');
  const uploadsDir = options.uploadsDir || path.join(publicDir, 'uploads');

  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  function loadDb() {
    if (!fs.existsSync(dataFile)) {
      const initial = createInitialData();
      saveDb(initial);
      return initial;
    }
    try {
      const raw = fs.readFileSync(dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed.settings || !Array.isArray(parsed.members) || !Array.isArray(parsed.sessions)) {
        throw new Error('Invalid DB structure');
      }
      if (!parsed.settings.hostUsername) parsed.settings.hostUsername = DEFAULT_HOST_USERNAME;
      if (!parsed.settings.hostPasswordHash) {
        parsed.settings.hostPasswordHash = hashPassword(DEFAULT_HOST_PASSWORD);
      }
      if (!parsed.settings.authSecret) {
        parsed.settings.authSecret = crypto.randomBytes(32).toString('hex');
      }
      if (!parsed.settings.webhookSecret) {
        parsed.settings.webhookSecret = crypto.randomBytes(12).toString('hex');
      }
      if (!parsed.settings.paymentVerifyMode) {
        parsed.settings.paymentVerifyMode = 'host_confirm';
      }
      return parsed;
    } catch {
      const initial = createInitialData();
      saveDb(initial);
      return initial;
    }
  }

  function saveDb(db) {
    const tmpFile = `${dataFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmpFile, dataFile);
  }

  let db = loadDb();
  const sseClients = new Set();

  function broadcastUpdate(reason = 'update') {
    const payload = `event: state\ndata: ${JSON.stringify({ reason, at: Date.now() })}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function signToken(username) {
    const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
    const body = Buffer.from(JSON.stringify({ u: username, exp })).toString('base64url');
    const sig = crypto
      .createHmac('sha256', db.settings.authSecret)
      .update(body)
      .digest('base64url');
    return `${body}.${sig}`;
  }

  function verifyToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', db.settings.authSecret)
      .update(body)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (!decoded.exp || Date.now() > decoded.exp) return null;
      if (decoded.u !== db.settings.hostUsername) return null;
      return decoded;
    } catch {
      return null;
    }
  }

  function getHostFromRequest(req) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    return verifyToken(token);
  }

  function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  function requireHost(req, res, customMessage = 'Chỉ HOST mới có quyền thực hiện thao tác này.') {
    const host = getHostFromRequest(req);
    if (!host) {
      sendJson(res, 403, { error: customMessage });
      return null;
    }
    return host;
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(new Error('PAYLOAD_TOO_LARGE'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (chunks.length === 0) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('INVALID_JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  function serveStatic(req, res, pathname) {
    let targetPath = pathname === '/' ? '/index.html' : pathname;
    try {
      targetPath = decodeURIComponent(targetPath);
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    const resolvedPublic = path.resolve(publicDir);
    const fullPath = path.resolve(resolvedPublic, `.${targetPath}`);
    if (fullPath !== resolvedPublic && !fullPath.startsWith(resolvedPublic + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    fs.stat(fullPath, (err, stats) => {
      if (err || !stats.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=60',
      });
      fs.createReadStream(fullPath).pipe(res);
    });
  }

  async function handleApi(req, res, pathname) {
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write('event: connected\ndata: {}\n\n');
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      const host = getHostFromRequest(req);
      sendJson(res, 200, {
        ...sanitizePublicState(db, Boolean(host)),
        isHost: Boolean(host),
        hostUsername: host ? host.u : null,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const username = normalizeText(body.username);
      const password = typeof body.password === 'string' ? body.password : '';
      if (
        username !== db.settings.hostUsername ||
        !verifyPassword(password, db.settings.hostPasswordHash)
      ) {
        sendJson(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu HOST.' });
        return;
      }
      const token = signToken(username);
      sendJson(res, 200, {
        token,
        username,
        isHost: true,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/auth/verify') {
      const host = getHostFromRequest(req);
      sendJson(res, 200, { isHost: Boolean(host), username: host ? host.u : null });
      return;
    }

    // Add member (Allowed for both Người tự đăng kí and HOST)
    if (req.method === 'POST' && pathname === '/api/members') {
      const body = await readJsonBody(req);
      const name = normalizeText(body.name);
      const note = normalizeText(body.note);
      if (!name) {
        sendJson(res, 400, { error: 'Vui lòng nhập tên thành viên.' });
        return;
      }
      if (name.length > 50) {
        sendJson(res, 400, { error: 'Tên thành viên tối đa 50 ký tự.' });
        return;
      }
      const duplicate = db.members.find(
        (m) => m.name.toLowerCase() === name.toLowerCase()
      );
      if (duplicate) {
        sendJson(res, 409, { error: `Thành viên "${duplicate.name}" đã có trong danh sách.` });
        return;
      }
      const member = {
        id: makeId('m'),
        name,
        note,
        createdAt: new Date().toISOString(),
      };
      db.members.push(member);
      saveDb(db);
      broadcastUpdate('member_added');
      sendJson(res, 201, { member, state: sanitizePublicState(db, Boolean(getHostFromRequest(req))) });
      return;
    }

    // Delete member (HOST ONLY)
    const deleteMemberMatch = pathname.match(/^\/api\/members\/([^/]+)$/);
    if (req.method === 'DELETE' && deleteMemberMatch) {
      if (!requireHost(req, res, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ')) return;
      const memberId = decodeURIComponent(deleteMemberMatch[1]);
      const idx = db.members.findIndex((m) => m.id === memberId);
      if (idx === -1) {
        sendJson(res, 404, { error: 'Không tìm thấy thành viên.' });
        return;
      }
      db.members.splice(idx, 1);
      for (const session of db.sessions) {
        for (const item of session.items) {
          item.participantIds = item.participantIds.filter((id) => id !== memberId);
        }
        session.payments = session.payments.filter((p) => p.memberId !== memberId);
      }
      saveDb(db);
      broadcastUpdate('member_deleted');
      sendJson(res, 200, { state: sanitizePublicState(db, true) });
      return;
    }

    // Create session (HOST ONLY)
    if (req.method === 'POST' && pathname === '/api/sessions') {
      if (!requireHost(req, res, 'Chỉ HOST mới có thể thêm buổi đánh mới.')) return;
      const body = await readJsonBody(req);
      const date = normalizeText(body.date) || new Date().toISOString().slice(0, 10);
      const title = normalizeText(body.title) || `Buổi đánh ngày ${date.split('-').reverse().join('/')}`;
      const targetCount = Math.max(0, normalizePositiveInt(body.targetCount, 0));
      const note = normalizeText(body.note);
      const validMemberIds = new Set(db.members.map((m) => m.id));
      const rawItems = Array.isArray(body.items) ? body.items : [];
      const items = rawItems
        .map((item) => normalizeItem(item, validMemberIds))
        .filter(Boolean);

      if (items.length === 0) {
        sendJson(res, 400, { error: 'Buổi đánh cần ít nhất 1 khoản chi tiêu.' });
        return;
      }

      const session = {
        id: makeId('s'),
        title,
        date,
        targetCount,
        note,
        createdAt: new Date().toISOString(),
        items,
        payments: [],
      };
      db.sessions.unshift(session);
      db.settings.isSampleData = false;
      saveDb(db);
      broadcastUpdate('session_created');
      sendJson(res, 201, { session, state: sanitizePublicState(db, true) });
      return;
    }

    // Update session & amounts & items (HOST ONLY)
    const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch && req.method === 'PATCH') {
      if (!requireHost(req, res, 'Chỉ HOST mới có thể chỉnh sửa buổi đánh hoặc điền tiền.')) return;
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const body = await readJsonBody(req);
      if (body.date !== undefined) {
        session.date = normalizeText(body.date) || session.date;
      }
      if (body.title !== undefined) {
        session.title = normalizeText(body.title) || session.title;
      }
      if (body.targetCount !== undefined) {
        session.targetCount = Math.max(0, normalizePositiveInt(body.targetCount, 0));
      }
      if (body.note !== undefined) {
        session.note = normalizeText(body.note);
      }
      if (Array.isArray(body.items)) {
        const validMemberIds = new Set(db.members.map((m) => m.id));
        const normalizedItems = body.items
          .map((item) => normalizeItem(item, validMemberIds))
          .filter(Boolean);
        if (normalizedItems.length === 0) {
          sendJson(res, 400, { error: 'Buổi đánh phải có ít nhất 1 khoản chi.' });
          return;
        }
        session.items = normalizedItems;
      }
      saveDb(db);
      broadcastUpdate('session_updated');
      sendJson(res, 200, { session, state: sanitizePublicState(db, true) });
      return;
    }

    // Delete session (HOST ONLY)
    if (sessionMatch && req.method === 'DELETE') {
      if (!requireHost(req, res, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ')) return;
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const idx = db.sessions.findIndex((s) => s.id === sessionId);
      if (idx === -1) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      db.sessions.splice(idx, 1);
      saveDb(db);
      broadcastUpdate('session_deleted');
      sendJson(res, 200, { state: sanitizePublicState(db, true) });
      return;
    }

    // Add item to existing session (HOST ONLY)
    const addItemMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/items$/);
    if (addItemMatch && req.method === 'POST') {
      if (!requireHost(req, res, 'Chỉ HOST mới có thể thêm khoản tiền mới.')) return;
      const sessionId = decodeURIComponent(addItemMatch[1]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const body = await readJsonBody(req);
      const validMemberIds = new Set(db.members.map((m) => m.id));
      const newItem = normalizeItem(body, validMemberIds);
      if (!newItem) {
        sendJson(res, 400, { error: 'Vui lòng nhập tên khoản chi.' });
        return;
      }
      session.items.push(newItem);
      saveDb(db);
      broadcastUpdate('item_added');
      sendJson(res, 201, { item: newItem, state: sanitizePublicState(db, true) });
      return;
    }

    // Delete item from session (HOST ONLY)
    const itemMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/items\/([^/]+)$/);
    if (itemMatch && req.method === 'DELETE') {
      if (!requireHost(req, res, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ')) return;
      const sessionId = decodeURIComponent(itemMatch[1]);
      const itemId = decodeURIComponent(itemMatch[2]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      if (session.items.length <= 1) {
        sendJson(res, 400, { error: 'Buổi đánh cần giữ lại ít nhất 1 khoản.' });
        return;
      }
      const idx = session.items.findIndex((i) => i.id === itemId);
      if (idx === -1) {
        sendJson(res, 404, { error: 'Không tìm thấy khoản chi.' });
        return;
      }
      session.items.splice(idx, 1);
      saveDb(db);
      broadcastUpdate('item_deleted');
      sendJson(res, 200, { state: sanitizePublicState(db, true) });
      return;
    }

    // Add participants to an item (Allowed for BOTH — append-only for non-host!)
    const addParticipantsMatch = pathname.match(
      /^\/api\/sessions\/([^/]+)\/items\/([^/]+)\/participants$/
    );
    if (addParticipantsMatch && req.method === 'POST') {
      const sessionId = decodeURIComponent(addParticipantsMatch[1]);
      const itemId = decodeURIComponent(addParticipantsMatch[2]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const item = session.items.find((i) => i.id === itemId);
      if (!item) {
        sendJson(res, 404, { error: 'Không tìm thấy khoản chi.' });
        return;
      }
      const body = await readJsonBody(req);
      const validMemberIds = new Set(db.members.map((m) => m.id));
      const toAdd = (Array.isArray(body.memberIds) ? body.memberIds : []).filter((id) =>
        validMemberIds.has(id)
      );
      if (toAdd.length === 0) {
        sendJson(res, 400, { error: 'Vui lòng chọn ít nhất 1 thành viên để thêm.' });
        return;
      }
      for (const id of toAdd) {
        if (!item.participantIds.includes(id)) {
          item.participantIds.push(id);
        }
      }
      saveDb(db);
      broadcastUpdate('participants_added');
      sendJson(res, 200, { item, state: sanitizePublicState(db, Boolean(getHostFromRequest(req))) });
      return;
    }

    // Remove participant from item (HOST ONLY)
    const removeParticipantMatch = pathname.match(
      /^\/api\/sessions\/([^/]+)\/items\/([^/]+)\/participants\/([^/]+)$/
    );
    if (removeParticipantMatch && req.method === 'DELETE') {
      if (!requireHost(req, res, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ')) return;
      const sessionId = decodeURIComponent(removeParticipantMatch[1]);
      const itemId = decodeURIComponent(removeParticipantMatch[2]);
      const memberId = decodeURIComponent(removeParticipantMatch[3]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const item = session.items.find((i) => i.id === itemId);
      if (!item) {
        sendJson(res, 404, { error: 'Không tìm thấy khoản chi.' });
        return;
      }
      item.participantIds = item.participantIds.filter((id) => id !== memberId);
      saveDb(db);
      broadcastUpdate('participant_removed');
      sendJson(res, 200, { item, state: sanitizePublicState(db, true) });
      return;
    }

    // Quick register 1+ members into selected items of a session (Allowed for BOTH — append-only!)
    const quickRegisterMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/register$/);
    if (quickRegisterMatch && req.method === 'POST') {
      const sessionId = decodeURIComponent(quickRegisterMatch[1]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const body = await readJsonBody(req);
      const validMemberIds = new Set(db.members.map((m) => m.id));
      const memberIds = (Array.isArray(body.memberIds) ? body.memberIds : []).filter((id) =>
        validMemberIds.has(id)
      );
      const itemIds = new Set(Array.isArray(body.itemIds) ? body.itemIds : []);
      if (memberIds.length === 0 || itemIds.size === 0) {
        sendJson(res, 400, { error: 'Hãy chọn tên thành viên và ít nhất 1 khoản tham gia.' });
        return;
      }
      for (const item of session.items) {
        if (itemIds.has(item.id)) {
          for (const memberId of memberIds) {
            if (!item.participantIds.includes(memberId)) {
              item.participantIds.push(memberId);
            }
          }
        }
      }
      saveDb(db);
      broadcastUpdate('quick_registered');
      sendJson(res, 200, { state: sanitizePublicState(db, Boolean(getHostFromRequest(req))) });
      return;
    }

    // Record payments (Allowed for BOTH — supports paying for multiple people via <Thanh toán cho>)
    const paymentsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/payments$/);
    if (paymentsMatch && req.method === 'POST') {
      const sessionId = decodeURIComponent(paymentsMatch[1]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const host = getHostFromRequest(req);
      const body = await readJsonBody(req);
      const entries = Array.isArray(body.entries) ? body.entries : [];
      const payerName = normalizeText(body.payerName) || 'Thành viên';
      const method = normalizeText(body.method) || 'vietqr';
      const note = normalizeText(body.note);

      if (entries.length === 0) {
        sendJson(res, 400, { error: 'Vui lòng chọn ít nhất 1 người trong mục Thanh toán cho.' });
        return;
      }

      const memberMap = new Map(db.members.map((m) => [m.id, m.name]));
      const validEntries = entries.filter(
        (e) => memberMap.has(e.memberId) && normalizePositiveInt(e.amount, 0) > 0
      );
      if (validEntries.length === 0) {
        sendJson(res, 400, { error: 'Số tiền thanh toán không hợp lệ.' });
        return;
      }

      const batchId = makeId('b');
      const refCode = `CL${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const autoTitle = `${payerName} ${formatDateVi(session.date)}`;
      const title = normalizeText(body.title) || autoTitle;
      const paidForNames = validEntries.map((e) => memberMap.get(e.memberId));
      const now = new Date().toISOString();
      const verifyMode = db.settings.paymentVerifyMode || 'host_confirm';
      const totalBatchAmount = validEntries.reduce(
        (sum, e) => sum + normalizePositiveInt(e.amount, 0),
        0
      );

      let matchedWebhookEvt = null;
      if (!host && verifyMode !== 'instant' && Array.isArray(db.bankEvents)) {
        const normTitle = stripVietnameseAccents(title).toLowerCase();
        matchedWebhookEvt = db.bankEvents.find((evt) => {
          if (evt.matched) return false;
          if (evt.amount < totalBatchAmount) return false;
          return normTitle && evt.normContent.includes(normTitle);
        });
        if (matchedWebhookEvt) {
          matchedWebhookEvt.matched = true;
        }
      }

      const isAutoConfirmed = Boolean(host) || verifyMode === 'instant' || Boolean(matchedWebhookEvt);
      const status = isAutoConfirmed ? 'confirmed' : 'pending';
      const confirmedBy = host ? 'host' : matchedWebhookEvt ? 'webhook' : verifyMode === 'instant' ? 'self' : null;

      for (const entry of validEntries) {
        session.payments.push({
          id: makeId('p'),
          batchId,
          refCode,
          title,
          memberId: entry.memberId,
          amount: normalizePositiveInt(entry.amount, 0),
          payerName,
          paidForNames,
          method,
          status,
          confirmedBy,
          confirmedAt: isAutoConfirmed ? now : null,
          note,
          createdAt: now,
        });
      }

      saveDb(db);
      broadcastUpdate('payment_recorded');
      sendJson(res, 201, {
        batchId,
        refCode,
        title,
        status,
        state: sanitizePublicState(db, Boolean(host)),
      });
      return;
    }

    // Confirm a pending payment batch (HOST ONLY)
    const confirmBatchMatch = pathname.match(
      /^\/api\/sessions\/([^/]+)\/payments\/batch\/([^/]+)\/confirm$/
    );
    if (confirmBatchMatch && req.method === 'POST') {
      if (!requireHost(req, res, 'Chỉ HOST mới có thể xác nhận đã nhận tiền.')) return;
      const sessionId = decodeURIComponent(confirmBatchMatch[1]);
      const batchId = decodeURIComponent(confirmBatchMatch[2]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const now = new Date().toISOString();
      let updated = 0;
      for (const p of session.payments) {
        if ((p.batchId || p.id) === batchId) {
          p.status = 'confirmed';
          p.confirmedBy = 'host';
          p.confirmedAt = now;
          updated += 1;
        }
      }
      if (updated === 0) {
        sendJson(res, 404, { error: 'Không tìm thấy giao dịch cần xác nhận.' });
        return;
      }
      saveDb(db);
      broadcastUpdate('payment_confirmed');
      sendJson(res, 200, { updated, state: sanitizePublicState(db, true) });
      return;
    }

    // Bank Transfer Webhook for Automatic Verification (SePay / Casso / Generic JSON)
    if (req.method === 'POST' && pathname === '/api/webhooks/bank-transfer') {
      const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const authHeader = String(req.headers.authorization || '');
      const bearerOrApiKey = authHeader.replace(/^(Bearer|Apikey)\s+/i, '').trim();
      const providedSecret =
        req.headers['x-webhook-secret'] ||
        req.headers['secure-token'] ||
        bearerOrApiKey ||
        reqUrl.searchParams.get('secret') ||
        '';

      if (!providedSecret || providedSecret !== db.settings.webhookSecret) {
        sendJson(res, 401, { error: 'Webhook secret không hợp lệ.' });
        return;
      }

      const body = await readJsonBody(req);
      const rawEvents = Array.isArray(body?.data) ? body.data : [body];
      const confirmedBatches = [];
      const now = new Date().toISOString();

      for (const evt of rawEvents) {
        if (!evt || typeof evt !== 'object') continue;
        if (evt.transferType && String(evt.transferType).toLowerCase() !== 'in') continue;
        const incomingAmount = normalizePositiveInt(
          evt.transferAmount ?? evt.amount ?? evt.value ?? 0,
          0
        );
        const content = normalizeText(
          evt.content || evt.description || evt.addInfo || evt.remark || ''
        );
        if (incomingAmount <= 0 || !content) continue;

        const normContent = stripVietnameseAccents(content).toLowerCase();
        let matchedThisEvent = false;

        // Collect all pending batches across sessions
        for (const session of db.sessions) {
          const batchGroups = new Map();
          for (const p of session.payments) {
            if (p.status !== 'pending') continue;
            const bKey = p.batchId || p.id;
            if (!batchGroups.has(bKey)) {
              batchGroups.set(bKey, {
                batchId: bKey,
                refCode: p.refCode || '',
                title: p.title || '',
                totalAmount: 0,
                items: [],
              });
            }
            const g = batchGroups.get(bKey);
            g.totalAmount += Number(p.amount) || 0;
            g.items.push(p);
          }

          for (const group of batchGroups.values()) {
            if (incomingAmount < group.totalAmount) continue;
            const refMatched =
              group.refCode && normContent.includes(group.refCode.toLowerCase());
            const normTitle = stripVietnameseAccents(group.title).toLowerCase();
            const titleMatched = normTitle && normContent.includes(normTitle);

            if (refMatched || titleMatched) {
              for (const p of group.items) {
                p.status = 'confirmed';
                p.confirmedBy = 'webhook';
                p.confirmedAt = now;
              }
              matchedThisEvent = true;
              confirmedBatches.push({
                sessionId: session.id,
                batchId: group.batchId,
                amount: group.totalAmount,
              });
              break;
            }
          }
          if (matchedThisEvent) break;
        }

        if (!matchedThisEvent) {
          if (!Array.isArray(db.bankEvents)) db.bankEvents = [];
          db.bankEvents.push({
            id: makeId('evt'),
            amount: incomingAmount,
            content,
            normContent,
            matched: false,
            receivedAt: now,
          });
          if (db.bankEvents.length > 50) {
            db.bankEvents = db.bankEvents.slice(-50);
          }
        }
      }

      saveDb(db);
      if (confirmedBatches.length > 0) {
        broadcastUpdate('payment_confirmed');
      }
      sendJson(res, 200, { ok: true, confirmedCount: confirmedBatches.length, confirmedBatches });
      return;
    }

    // Delete payment record (HOST ONLY)
    const deletePaymentMatch = pathname.match(
      /^\/api\/sessions\/([^/]+)\/payments\/([^/]+)$/
    );
    if (deletePaymentMatch && req.method === 'DELETE') {
      if (!requireHost(req, res, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ')) return;
      const sessionId = decodeURIComponent(deletePaymentMatch[1]);
      const paymentId = decodeURIComponent(deletePaymentMatch[2]);
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'Không tìm thấy buổi đánh.' });
        return;
      }
      const idx = session.payments.findIndex((p) => p.id === paymentId);
      if (idx === -1) {
        sendJson(res, 404, { error: 'Không tìm thấy giao dịch thanh toán.' });
        return;
      }
      session.payments.splice(idx, 1);
      saveDb(db);
      broadcastUpdate('payment_deleted');
      sendJson(res, 200, { state: sanitizePublicState(db, true) });
      return;
    }

    // Update Host / Bank / VietQR settings (HOST ONLY)
    if (req.method === 'PUT' && pathname === '/api/settings') {
      if (!requireHost(req, res, 'Chỉ HOST mới có thể thay đổi cài đặt.')) return;
      const body = await readJsonBody(req);
      if (body.clubName !== undefined) {
        db.settings.clubName = normalizeText(body.clubName) || 'Nhóm Cầu Lông Chung';
      }
      if (body.bankId !== undefined) db.settings.bankId = normalizeText(body.bankId);
      if (body.bankName !== undefined) db.settings.bankName = normalizeText(body.bankName);
      if (body.accountNo !== undefined) db.settings.accountNo = normalizeText(body.accountNo);
      if (body.accountName !== undefined) db.settings.accountName = normalizeText(body.accountName);
      if (body.qrTemplate !== undefined) {
        const tpl = normalizeText(body.qrTemplate);
        if (['compact2', 'compact', 'qr_only', 'print'].includes(tpl)) {
          db.settings.qrTemplate = tpl;
        }
      }
      if (body.paymentVerifyMode !== undefined) {
        const mode = normalizeText(body.paymentVerifyMode);
        if (['host_confirm', 'auto_webhook', 'instant'].includes(mode)) {
          db.settings.paymentVerifyMode = mode;
        }
      }
      if (body.webhookSecret !== undefined && normalizeText(body.webhookSecret).length >= 6) {
        db.settings.webhookSecret = normalizeText(body.webhookSecret);
      }
      if (body.regenerateWebhookSecret === true) {
        db.settings.webhookSecret = crypto.randomBytes(12).toString('hex');
      }
      if (body.clearQrImage === true) {
        db.settings.hostQrImage = '';
      }
      if (body.newPassword) {
        const newPass = String(body.newPassword);
        if (newPass.length < 4) {
          sendJson(res, 400, { error: 'Mật khẩu mới cần ít nhất 4 ký tự.' });
          return;
        }
        db.settings.hostPasswordHash = hashPassword(newPass);
      }
      saveDb(db);
      broadcastUpdate('settings_updated');
      sendJson(res, 200, { state: sanitizePublicState(db, true) });
      return;
    }

    // Upload Host QR Image (HOST ONLY)
    if (req.method === 'POST' && pathname === '/api/settings/qr-image') {
      if (!requireHost(req, res, 'Chỉ HOST mới có thể tải ảnh QR lên.')) return;
      const body = await readJsonBody(req);
      const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
      const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) {
        sendJson(res, 400, { error: 'Ảnh QR phải là định dạng PNG, JPG, WEBP hoặc GIF.' });
        return;
      }
      const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
      const buffer = Buffer.from(match[2], 'base64');
      const filename = `host-qr-${Date.now()}.${ext}`;
      fs.writeFileSync(path.join(uploadsDir, filename), buffer);
      db.settings.hostQrImage = `/uploads/${filename}?v=${Date.now()}`;
      saveDb(db);
      broadcastUpdate('qr_image_updated');
      sendJson(res, 200, { hostQrImage: db.settings.hostQrImage, state: sanitizePublicState(db, true) });
      return;
    }

    // Reset sample data / Clear all sessions (HOST ONLY)
    if (req.method === 'POST' && pathname === '/api/admin/clear-all') {
      if (!requireHost(req, res, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ')) return;
      db.sessions = [];
      db.settings.isSampleData = false;
      saveDb(db);
      broadcastUpdate('cleared_sessions');
      sendJson(res, 200, { state: sanitizePublicState(db, true) });
      return;
    }

    sendJson(res, 404, { error: 'API endpoint không tồn tại.' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url.pathname);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end('Method Not Allowed');
        return;
      }
      serveStatic(req, res, url.pathname);
    } catch (err) {
      if (err && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'Dung lượng dữ liệu/ảnh quá lớn (tối đa 8MB).' });
        return;
      }
      if (err && err.message === 'INVALID_JSON') {
        sendJson(res, 400, { error: 'Dữ liệu gửi lên không hợp lệ.' });
        return;
      }
      console.error('Server error:', err);
      sendJson(res, 500, { error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createApp();
  server.listen(port, () => {
    console.log(`Badminton Fee Manager đang chạy tại http://localhost:${port}`);
    console.log(`Tài khoản HOST mặc định: ${DEFAULT_HOST_USERNAME} / ${DEFAULT_HOST_PASSWORD}`);
  });
}

module.exports = {
  createApp,
  DEFAULT_HOST_USERNAME,
  DEFAULT_HOST_PASSWORD,
};
