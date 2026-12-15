const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');

const {
  createApp,
  DEFAULT_HOST_USERNAME,
  DEFAULT_HOST_PASSWORD,
} = require('../server');

function createTestEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'badminton-test-'));
  const server = createApp({
    dataFile: path.join(tmpDir, 'db.json'),
    uploadsDir: path.join(tmpDir, 'uploads'),
  });
  return {
    server,
    tmpDir,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function dispatchRequest(server, pathname, { method = 'GET', body, token, headers: extraHeaders = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = new PassThrough();
    req.method = method;
    req.url = pathname;
    req.headers = { host: 'localhost:3000', ...extraHeaders };
    if (token) req.headers.authorization = `Bearer ${token}`;
    if (body !== undefined) {
      req.headers['content-type'] = 'application/json';
    }

    const resChunks = [];
    let statusCode = 200;
    let resHeaders = {};

    const res = new PassThrough();
    res.writeHead = (code, headers = {}) => {
      statusCode = code;
      for (const [k, v] of Object.entries(headers)) {
        resHeaders[k.toLowerCase()] = v;
      }
      return res;
    };
    res.setHeader = (k, v) => {
      resHeaders[k.toLowerCase()] = v;
    };
    res.on('data', (chunk) => resChunks.push(Buffer.from(chunk)));
    res.on('finish', () => {
      const raw = Buffer.concat(resChunks);
      const contentType = resHeaders['content-type'] || '';
      if (contentType.includes('application/json')) {
        try {
          resolve({ status: statusCode, headers: resHeaders, data: JSON.parse(raw.toString('utf8')) });
        } catch (err) {
          reject(err);
        }
      } else {
        resolve({ status: statusCode, headers: resHeaders, buffer: raw });
      }
    });
    res.on('error', reject);

    server.emit('request', req, res);

    if (body !== undefined) {
      req.end(JSON.stringify(body));
    } else {
      req.end();
    }
  });
}

test('Full Badminton Fee Manager API & Role Permission Flow', async () => {
  const env = createTestEnv();
  try {
    // 1. Initial public state does not leak password hash or secret, defaults to non-host
    const init = await dispatchRequest(env.server, '/api/state');
    assert.equal(init.status, 200);
    assert.equal(init.data.isHost, false);
    assert.equal(init.data.settings.hostPasswordHash, undefined);
    assert.equal(init.data.settings.authSecret, undefined);
    assert.ok(init.data.members.length >= 1);
    assert.ok(init.data.sessions.length >= 1);

    // 2. Host login fails with wrong credentials and succeeds with default credentials
    const badLogin = await dispatchRequest(env.server, '/api/auth/login', {
      method: 'POST',
      body: { username: DEFAULT_HOST_USERNAME, password: 'wrong' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await dispatchRequest(env.server, '/api/auth/login', {
      method: 'POST',
      body: { username: DEFAULT_HOST_USERNAME, password: DEFAULT_HOST_PASSWORD },
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data.isHost, true);
    assert.ok(goodLogin.data.token);
    const hostToken = goodLogin.data.token;

    // 3. Non-host CAN add a member, duplicate fails
    const addMem = await dispatchRequest(env.server, '/api/members', {
      method: 'POST',
      body: { name: 'Quân Test', note: 'Bạn mới' },
    });
    assert.equal(addMem.status, 201);
    const newMemberId = addMem.data.member.id;

    const dupMem = await dispatchRequest(env.server, '/api/members', {
      method: 'POST',
      body: { name: 'quân test' },
    });
    assert.equal(dupMem.status, 409);

    // 4. Non-host CANNOT delete member or create session -> LIÊN HỆ RIÊNG NAM ĐỂ XOÁ
    const delMemDenied = await dispatchRequest(env.server, `/api/members/${newMemberId}`, {
      method: 'DELETE',
    });
    assert.equal(delMemDenied.status, 403);
    assert.equal(delMemDenied.data.error, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');

    const createSessDenied = await dispatchRequest(env.server, '/api/sessions', {
      method: 'POST',
      body: { date: '2026-12-20', items: [{ name: 'Tiền sân', amount: 100000 }] },
    });
    assert.equal(createSessDenied.status, 403);

    // 5. HOST creates a new session (<+> Nhóm đánh) with multiple expense items
    const createSess = await dispatchRequest(env.server, '/api/sessions', {
      method: 'POST',
      token: hostToken,
      body: {
        date: '2026-12-20',
        title: 'Buổi tối Chủ Nhật',
        targetCount: 6,
        items: [
          {
            name: 'Tiền buổi đánh',
            amount: 300000,
            splitMode: 'auto',
            participantIds: ['m_nam', 'm_minh'],
          },
          {
            name: 'Tiền nước',
            amount: 60000,
            splitMode: 'fixed',
            customHeadcount: 3,
            participantIds: ['m_nam'],
          },
        ],
      },
    });
    assert.equal(createSess.status, 201);
    const sessionId = createSess.data.session.id;
    const courtItemId = createSess.data.session.items[0].id;
    const waterItemId = createSess.data.session.items[1].id;

    // 6. HOST adds an extra expense item later ("Tiền ăn sau buổi đánh")
    const addFoodItem = await dispatchRequest(env.server, `/api/sessions/${sessionId}/items`, {
      method: 'POST',
      token: hostToken,
      body: { name: 'Tiền ăn sau buổi đánh', amount: 200000, splitMode: 'auto' },
    });
    assert.equal(addFoodItem.status, 201);
    const foodItemId = addFoodItem.data.item.id;

    // 7. Non-host ("Người tự đăng kí") adds Quân Test to court & food items ("tự add sau")
    const selfAdd = await dispatchRequest(env.server, `/api/sessions/${sessionId}/register`, {
      method: 'POST',
      body: {
        memberIds: [newMemberId],
        itemIds: [courtItemId, foodItemId],
      },
    });
    assert.equal(selfAdd.status, 200);

    // Also non-host adds m_minh to water item
    const selfAddWater = await dispatchRequest(
      env.server,
      `/api/sessions/${sessionId}/items/${waterItemId}/participants`,
      {
        method: 'POST',
        body: { memberIds: ['m_minh'] },
      }
    );
    assert.equal(selfAddWater.status, 200);

    // Non-host CANNOT remove participant
    const removePartDenied = await dispatchRequest(
      env.server,
      `/api/sessions/${sessionId}/items/${courtItemId}/participants/${newMemberId}`,
      { method: 'DELETE' }
    );
    assert.equal(removePartDenied.status, 403);
    assert.equal(removePartDenied.data.error, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');

    // 8. Non-host submits multi-person payment (<Thanh toán cho> m_minh & newMemberId)
    // Auto-title = "Minh ck gộp 20/12/2026" and starts in 'pending' until confirmed
    const payMulti = await dispatchRequest(env.server, `/api/sessions/${sessionId}/payments`, {
      method: 'POST',
      body: {
        payerName: 'Minh ck gộp',
        method: 'vietqr',
        entries: [
          { memberId: 'm_minh', amount: 120000 },
          { memberId: newMemberId, amount: 300000 },
        ],
      },
    });
    assert.equal(payMulti.status, 201);
    assert.equal(payMulti.data.status, 'pending');
    assert.equal(payMulti.data.title, 'Minh ck gộp 20/12/2026');
    const createdSession = payMulti.data.state.sessions.find((s) => s.id === sessionId);
    assert.equal(createdSession.payments.length, 2);
    assert.equal(createdSession.payments[0].status, 'pending');
    assert.deepEqual(createdSession.payments[0].paidForNames, ['Minh', 'Quân Test']);

    // Non-host CANNOT confirm or delete payment
    const confirmDenied = await dispatchRequest(
      env.server,
      `/api/sessions/${sessionId}/payments/batch/${payMulti.data.batchId}/confirm`,
      { method: 'POST' }
    );
    assert.equal(confirmDenied.status, 403);

    const delPayDenied = await dispatchRequest(
      env.server,
      `/api/sessions/${sessionId}/payments/${createdSession.payments[0].id}`,
      { method: 'DELETE' }
    );
    assert.equal(delPayDenied.status, 403);
    assert.equal(delPayDenied.data.error, 'LIÊN HỆ RIÊNG NAM ĐỂ XOÁ');

    // 8b. Bank Webhook verification flow
    const hostState = await dispatchRequest(env.server, '/api/state', { token: hostToken });
    const webhookSecret = hostState.data.settings.webhookSecret;
    assert.ok(webhookSecret);

    const badWebhook = await dispatchRequest(env.server, '/api/webhooks/bank-transfer', {
      method: 'POST',
      headers: { authorization: 'Apikey wrong-secret' },
      body: { transferType: 'in', transferAmount: 420000, content: 'Minh ck gop 20 12 2026' },
    });
    assert.equal(badWebhook.status, 401);

    // Too small amount should not confirm
    const underpaidWebhook = await dispatchRequest(env.server, '/api/webhooks/bank-transfer', {
      method: 'POST',
      headers: { authorization: `Apikey ${webhookSecret}` },
      body: { transferType: 'in', transferAmount: 100000, content: 'Minh ck gop 20 12 2026' },
    });
    assert.equal(underpaidWebhook.status, 200);
    assert.equal(underpaidWebhook.data.confirmedCount, 0);

    // Matching amount & title confirms pending batch automatically
    const validWebhook = await dispatchRequest(env.server, '/api/webhooks/bank-transfer', {
      method: 'POST',
      headers: { authorization: `Apikey ${webhookSecret}` },
      body: { transferType: 'in', transferAmount: 420000, content: 'MBVCB Minh ck gop 20/12/2026 FT123' },
    });
    assert.equal(validWebhook.status, 200);
    assert.equal(validWebhook.data.confirmedCount, 1);

    const afterWebhookState = await dispatchRequest(env.server, '/api/state');
    const sessAfterWh = afterWebhookState.data.sessions.find((s) => s.id === sessionId);
    assert.equal(sessAfterWh.payments[0].status, 'confirmed');
    assert.equal(sessAfterWh.payments[0].confirmedBy, 'webhook');

    // 8c. Pre-arrived webhook before user clicks "Tôi đã chuyển khoản" also auto-confirms
    const preWebhook = await dispatchRequest(env.server, '/api/webhooks/bank-transfer', {
      method: 'POST',
      headers: { 'x-webhook-secret': webhookSecret },
      body: { transferType: 'in', transferAmount: 20000, content: 'Nam 20/12/2026' },
    });
    assert.equal(preWebhook.status, 200);
    assert.equal(preWebhook.data.confirmedCount, 0);

    const payNamPre = await dispatchRequest(env.server, `/api/sessions/${sessionId}/payments`, {
      method: 'POST',
      body: {
        payerName: 'Nam',
        entries: [{ memberId: 'm_nam', amount: 20000 }],
      },
    });
    assert.equal(payNamPre.status, 201);
    assert.equal(payNamPre.data.status, 'confirmed');

    // 8d. HOST manual confirm on pending batch works
    const payPending = await dispatchRequest(env.server, `/api/sessions/${sessionId}/payments`, {
      method: 'POST',
      body: {
        payerName: 'Hùng',
        entries: [{ memberId: 'm_hung', amount: 50000 }],
      },
    });
    assert.equal(payPending.data.status, 'pending');
    const hostConfirm = await dispatchRequest(
      env.server,
      `/api/sessions/${sessionId}/payments/batch/${payPending.data.batchId}/confirm`,
      { method: 'POST', token: hostToken }
    );
    assert.equal(hostConfirm.status, 200);
    const hungPay = hostConfirm.data.state.sessions
      .find((s) => s.id === sessionId)
      .payments.find((p) => p.batchId === payPending.data.batchId);
    assert.equal(hungPay.status, 'confirmed');
    assert.equal(hungPay.confirmedBy, 'host');

    // 9. HOST updates VietQR settings & uploads QR image
    const updSettings = await dispatchRequest(env.server, '/api/settings', {
      method: 'PUT',
      token: hostToken,
      body: {
        bankId: '970422',
        bankName: 'MB Bank',
        accountNo: '0987654321',
        accountName: 'NGUYEN THANH NAM',
      },
    });
    assert.equal(updSettings.status, 200);
    assert.equal(updSettings.data.state.settings.accountNo, '0987654321');

    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const uploadQr = await dispatchRequest(env.server, '/api/settings/qr-image', {
      method: 'POST',
      token: hostToken,
      body: { dataUrl: tinyPngDataUrl },
    });
    assert.equal(uploadQr.status, 200);
    assert.ok(uploadQr.data.hostQrImage.startsWith('/uploads/host-qr-'));
    const uploadedFileName = path.basename(uploadQr.data.hostQrImage.split('?')[0]);
    assert.ok(fs.existsSync(path.join(env.tmpDir, 'uploads', uploadedFileName)));

    // 10. Static HTML route serves index.html cleanly
    const htmlRes = await dispatchRequest(env.server, '/');
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.buffer.toString('utf8').includes('Nhóm Cầu Lông Chung'));

    // 11. HOST CAN delete payment, participant, session, and member
    const delPayOk = await dispatchRequest(
      env.server,
      `/api/sessions/${sessionId}/payments/${createdSession.payments[0].id}`,
      { method: 'DELETE', token: hostToken }
    );
    assert.equal(delPayOk.status, 200);

    const delPartOk = await dispatchRequest(
      env.server,
      `/api/sessions/${sessionId}/items/${courtItemId}/participants/${newMemberId}`,
      { method: 'DELETE', token: hostToken }
    );
    assert.equal(delPartOk.status, 200);

    const delSessOk = await dispatchRequest(env.server, `/api/sessions/${sessionId}`, {
      method: 'DELETE',
      token: hostToken,
    });
    assert.equal(delSessOk.status, 200);

    const delMemOk = await dispatchRequest(env.server, `/api/members/${newMemberId}`, {
      method: 'DELETE',
      token: hostToken,
    });
    assert.equal(delMemOk.status, 200);
  } finally {
    env.cleanup();
  }
});

test('All DOM IDs referenced in public/app.js exist in public/index.html', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const jsGetIds = [...js.matchAll(/document\.getElementById\('([^']+)'\)/g)].map((m) => m[1]);
  const dynamicOnlyIds = new Set(['liveVietQrImg']);

  for (const id of jsGetIds) {
    if (dynamicOnlyIds.has(id)) continue;
    assert.ok(htmlIds.has(id), `Missing DOM element id="${id}" in public/index.html`);
  }
});
