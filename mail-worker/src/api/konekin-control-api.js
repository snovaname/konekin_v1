import app from '../hono/hono';
import KvConst from '../const/kv-const';
import settingService from '../service/setting-service';
import emailService from '../service/email-service';

const encoder = new TextEncoder();
const MAX_SKEW_MS = 5 * 60 * 1000;

function base64urlDecode(str) {
	let normalized = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
	while (normalized.length % 4) normalized += '=';
	return Uint8Array.from(atob(normalized), (ch) => ch.charCodeAt(0));
}

function maskKeyHint(token) {
	if (!token) return null;
	const t = String(token).trim();
	if (!t) return null;
	if (t.startsWith('xkeysib-')) return t.length > 12 ? `xkeysib-••••${t.slice(-4)}` : 'xkeysib-••••';
	if (t.startsWith('re_')) return t.length > 7 ? `re_••••${t.slice(-4)}` : 're_••••';
	if (t.length >= 8) return `${t.slice(0, 3)}••••${t.slice(-4)}`;
	return '••••';
}

function emptyProvider() {
	return {
		connected: false,
		authType: null,
		keyHint: null,
		domainVerified: null,
		domainCheckNote: null,
	};
}

function parseGrantRow(rawCredentials) {
	if (!rawCredentials) return emptyProvider();
	try {
		const grant = JSON.parse(rawCredentials);
		const hasOAuthRefresh = Boolean(
			grant?.refreshToken && grant?.clientId && grant.clientId !== 'api-key'
		);
		const isApiKey =
			!hasOAuthRefresh &&
			(grant?.clientId === 'api-key' ||
				String(grant?.accessToken || '').startsWith('xkeysib-') ||
				String(grant?.accessToken || '').startsWith('re_'));
		return {
			connected: true,
			authType: isApiKey ? 'api-key' : 'oauth',
			keyHint: isApiKey ? maskKeyHint(grant?.accessToken) : null,
			domainVerified: typeof grant?.domainVerified === 'boolean' ? grant.domainVerified : null,
			domainCheckNote: grant?.domainCheckNote ?? null,
			expiresAt: typeof grant?.expiresAt === 'number' ? grant.expiresAt : null,
			hasRefreshToken: Boolean(grant?.refreshToken),
		};
	} catch {
		return {
			connected: true,
			authType: 'oauth',
			keyHint: null,
			domainVerified: null,
			domainCheckNote: null,
		};
	}
}

async function ensureGrantTables(db) {
	await db.batch([
		db.prepare(
			'CREATE TABLE IF NOT EXISTS resend_grant (domain TEXT PRIMARY KEY, credentials TEXT NOT NULL, lease TEXT, lease_until INTEGER DEFAULT 0)'
		),
		db.prepare(
			'CREATE TABLE IF NOT EXISTS brevo_grant (domain TEXT PRIMARY KEY, credentials TEXT NOT NULL, lease TEXT, lease_until INTEGER DEFAULT 0)'
		),
	]);
}

async function verifyControlSignature(c, bodyText) {
	const secret = String(c.env?.jwt_secret || '');
	if (!secret) return false;

	const tsRaw = c.req.header('X-Konekin-Control-Ts') || '';
	const sigRaw = c.req.header('X-Konekin-Control-Sig') || '';
	if (!tsRaw || !sigRaw) return false;

	const ts = Number(tsRaw);
	if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_SKEW_MS) {
		return false;
	}

	let sigBytes;
	try {
		sigBytes = base64urlDecode(sigRaw);
	} catch {
		return false;
	}

	const url = new URL(c.req.url);
	const normalizedPath = url.pathname.replace(/^\/api(?=\/|$)/, '') + url.search;
	const canonical = `${tsRaw}.${c.req.method.toUpperCase()}.${normalizedPath}.${bodyText}`;

	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['verify']
	);

	return crypto.subtle.verify('HMAC', key, sigBytes, encoder.encode(canonical));
}

async function readProviderState(c, normalizedDomain) {
	await ensureGrantTables(c.env.db);
	const [brevoRow, resendRow, settingRow] = await Promise.all([
		c.env.db
			.prepare('SELECT credentials FROM brevo_grant WHERE LOWER(domain) = ? LIMIT 1')
			.bind(normalizedDomain)
			.first()
			.catch(() => null),
		c.env.db
			.prepare('SELECT credentials FROM resend_grant WHERE LOWER(domain) = ? LIMIT 1')
			.bind(normalizedDomain)
			.first()
			.catch(() => null),
		c.env.db
			.prepare('SELECT send FROM setting LIMIT 1')
			.first()
			.catch(() => null),
	]);

	let resendState = parseGrantRow(resendRow?.credentials);
	if (!resendState.connected) {
		const manualRow = await c.env.db
			.prepare('SELECT domain FROM resend_manual WHERE LOWER(domain) = ? LIMIT 1')
			.bind(normalizedDomain)
			.first()
			.catch(() => null);
		if (manualRow?.domain) {
			resendState = {
				connected: true,
				authType: 'api-key',
				keyHint: 'API Key',
				domainVerified: null,
				domainCheckNote: null,
			};
		}
	}

	const brevoState = parseGrantRow(brevoRow?.credentials);
	const sendEnabled = settingRow == null ? true : Number(settingRow.send) === 0;

	return {
		sendEnabled,
		brevo: brevoState,
		resend: resendState,
	};
}

app.use('/konekin-control/*', async (c, next) => {
	const method = c.req.method.toUpperCase();
	const bodyText = method === 'GET' || method === 'HEAD' || method === 'DELETE' ? '' : await c.req.text();
	const valid = await verifyControlSignature(c, bodyText);
	if (!valid) {
		return c.json({ code: 401, message: 'Invalid control signature' }, 401);
	}
	c.set('controlRawBody', bodyText);
	return await next();
});

app.get('/konekin-control/providers', async (c) => {
	const domain = String(c.req.query('domain') || '').trim().toLowerCase().replace(/^@/, '');
	if (!domain) {
		return c.json({ code: 400, message: 'domain is required' }, 400);
	}
	const data = await readProviderState(c, domain);
	return c.json({ code: 200, data });
});

app.put('/konekin-control/providers', async (c) => {
	let payload = null;
	try {
		payload = JSON.parse(c.get('controlRawBody') || '{}');
	} catch {
		return c.json({ code: 400, message: 'Invalid JSON body' }, 400);
	}

	const provider = String(payload?.provider || '').toLowerCase();
	const domain = String(payload?.domain || '').trim().toLowerCase().replace(/^@/, '');
	const grant = payload?.grant;

	if ((provider !== 'resend' && provider !== 'brevo') || !domain || !grant || !grant.accessToken) {
		return c.json({ code: 400, message: 'provider, domain, and grant.accessToken are required' }, 400);
	}

	await ensureGrantTables(c.env.db);
	const tableName = provider === 'brevo' ? 'brevo_grant' : 'resend_grant';
	const stored = JSON.stringify({
		accessToken: String(grant.accessToken),
		refreshToken: String(grant.refreshToken || ''),
		expiresAt: Number(grant.expiresAt) || 4102444800000,
		clientId: String(grant.clientId || 'api-key'),
		domainVerified: typeof grant.domainVerified === 'boolean' ? grant.domainVerified : null,
		domainCheckNote: grant.domainCheckNote ?? null,
	});

	if (provider === 'resend') {
		await c.env.db
			.prepare('DELETE FROM resend_manual WHERE LOWER(domain) = ?')
			.bind(domain)
			.run()
			.catch(() => {});
	}

	await c.env.db
		.prepare(`INSERT OR REPLACE INTO ${tableName} (domain, credentials, lease, lease_until) VALUES (?, ?, NULL, 0)`)
		.bind(domain, stored)
		.run();

	// Ensure outbound sending toggle (setting.send) is OPEN (0) atomically in D1 & KV cache
	const settingRow = await c.env.db.prepare('SELECT send FROM setting LIMIT 1').first().catch(() => null);
	if (settingRow && Number(settingRow.send) !== 0) {
		await settingService.set(c, { send: 0 }).catch(async () => {
			await c.env.db.prepare('UPDATE setting SET send = 0').run().catch(() => {});
			await c.env.kv.delete(KvConst.SETTING).catch(() => {});
		});
	}

	const data = await readProviderState(c, domain);
	return c.json({ code: 200, data });
});

app.delete('/konekin-control/providers', async (c) => {
	const provider = String(c.req.query('provider') || '').toLowerCase();
	const domain = String(c.req.query('domain') || '').trim().toLowerCase().replace(/^@/, '');
	if ((provider !== 'resend' && provider !== 'brevo') || !domain) {
		return c.json({ code: 400, message: 'provider and domain are required' }, 400);
	}

	await ensureGrantTables(c.env.db);
	const tableName = provider === 'brevo' ? 'brevo_grant' : 'resend_grant';

	if (provider === 'resend') {
		try {
			const existing = await c.env.db
				.prepare('SELECT credentials FROM resend_grant WHERE LOWER(domain) = ? LIMIT 1')
				.bind(domain)
				.first();
			if (existing?.credentials) {
				const grant = JSON.parse(existing.credentials);
				if (grant?.clientId && grant.clientId !== 'api-key' && grant.refreshToken) {
					await fetch('https://api.resend.com/oauth/revoke', {
						method: 'POST',
						headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
						body: new URLSearchParams({
							client_id: String(grant.clientId),
							token: String(grant.refreshToken),
							token_type_hint: 'refresh_token',
						}),
					}).catch(() => {});
				}
			}
		} catch {
			// Best-effort revoke only
		}
		await c.env.db
			.prepare('DELETE FROM resend_manual WHERE LOWER(domain) = ?')
			.bind(domain)
			.run()
			.catch(() => {});
	}

	await c.env.db
		.prepare(`DELETE FROM ${tableName} WHERE LOWER(domain) = ?`)
		.bind(domain)
		.run();

	const data = await readProviderState(c, domain);
	return c.json({ code: 200, data });
});

app.post('/konekin-control/enable-send', async (c) => {
	await settingService.set(c, { send: 0 }).catch(async () => {
		await c.env.db.prepare('UPDATE setting SET send = 0').run();
		await c.env.kv.delete(KvConst.SETTING).catch(() => {});
	});
	return c.json({ code: 200, data: { sendEnabled: true } });
});

app.post('/konekin-control/reset-password', async (c) => {
	let payload = null;
	try {
		payload = JSON.parse(c.get('controlRawBody') || '{}');
	} catch {
		return c.json({ code: 400, message: 'Invalid JSON body' }, 400);
	}

	const email = String(payload?.email || '').trim().toLowerCase();
	const salt = String(payload?.salt || '');
	const hash = String(payload?.hash || '');
	if (!email || !salt || !hash) {
		return c.json({ code: 400, message: 'email, salt, and hash are required' }, 400);
	}

	const target = await c.env.db
		.prepare('SELECT user_id FROM user WHERE LOWER(email) = ? AND is_del = 0 LIMIT 1')
		.bind(email)
		.first();

	if (!target?.user_id) {
		return c.json({ code: 404, message: `Akun webmail ${email} tidak ditemukan` }, 404);
	}

	await c.env.db
		.prepare('UPDATE user SET password = ?, salt = ? WHERE user_id = ?')
		.bind(hash, salt, target.user_id)
		.run();

	await c.env.kv.delete(`${KvConst.AUTH_INFO}${target.user_id}`).catch(() => {});

	return c.json({ code: 200, data: { updated: true, userId: target.user_id } });
});

app.post('/konekin-control/test-email', async (c) => {
	let payload = null;
	try {
		payload = JSON.parse(c.get('controlRawBody') || '{}');
	} catch {
		return c.json({ code: 400, message: 'Invalid JSON body' }, 400);
	}

	const toEmail = String(payload?.toEmail || '').trim();
	const requestedFrom = String(payload?.fromEmail || c.env.admin || '').trim().toLowerCase();
	const subject = String(payload?.subject || 'Uji Pengiriman Email').trim();
	const text = String(payload?.text || '');
	const content = String(payload?.content || text);
	const name = String(payload?.name || 'Webmail').trim();

	if (!toEmail) {
		return c.json({ code: 400, message: 'toEmail is required' }, 400);
	}

	let userRow = requestedFrom
		? await c.env.db
				.prepare('SELECT user_id, email FROM user WHERE LOWER(email) = ? AND is_del = 0 LIMIT 1')
				.bind(requestedFrom)
				.first()
		: null;
	if (!userRow) {
		userRow = await c.env.db
			.prepare('SELECT user_id, email FROM user WHERE is_del = 0 ORDER BY user_id ASC LIMIT 1')
			.first();
	}
	if (!userRow?.user_id) {
		return c.json({ code: 404, message: 'Akun admin webmail tidak ditemukan.' }, 404);
	}

	let accRow = requestedFrom
		? await c.env.db
				.prepare('SELECT account_id, email FROM account WHERE user_id = ? AND LOWER(email) = ? AND is_del = 0 LIMIT 1')
				.bind(userRow.user_id, requestedFrom)
				.first()
		: null;
	if (!accRow) {
		accRow = await c.env.db
			.prepare('SELECT account_id, email FROM account WHERE user_id = ? AND is_del = 0 ORDER BY account_id ASC LIMIT 1')
			.bind(userRow.user_id)
			.first();
	}
	if (!accRow?.account_id) {
		return c.json({ code: 404, message: 'Akun pengirim admin tidak ditemukan pada webmail.' }, 404);
	}

	try {
		await emailService.send(
			c,
			{
				accountId: Number(accRow.account_id),
				name,
				receiveEmail: [toEmail],
				subject,
				text,
				content,
				attachments: [],
			},
			Number(userRow.user_id)
		);
		return c.json({ code: 200, data: { fromEmail: accRow.email, toEmail } });
	} catch (err) {
		const msg = err instanceof Error ? err.message : 'Gagal mengirim email tes';
		return c.json({ code: 400, message: msg }, 400);
	}
});
