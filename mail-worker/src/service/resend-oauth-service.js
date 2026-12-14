import BizError from '../error/biz-error';
import settingService from './setting-service';
import secretCrypto from '../utils/secret-crypto';

const tokenUrl = 'https://api.resend.com/oauth/token';
const resendDomainUrl = 'https://api.resend.com/domains';

function base64Url(bytes) {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomBase64Url(length = 32) {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	return base64Url(bytes);
}

async function createChallenge(verifier) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
	return base64Url(new Uint8Array(digest));
}

function originFor(c) {
	return new URL(c.req.url).origin;
}

function requireAdmin(c) {
	if (c.get('user')?.email !== c.env.admin) throw new BizError('Administrator access required', 403);
}

async function checkDomain(c, domain) {
	requireAdmin(c);
	const { domainList } = await settingService.query(c);
	if (!domainList.includes('@' + domain)) throw new BizError('Invalid sender domain', 400);
}

function tokenRequest(params) {
	return fetch(tokenUrl, {
		method: 'POST',
		redirect: 'error',
		signal: AbortSignal.timeout(12000),
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
			Accept: 'application/json',
		},
		body: new URLSearchParams(params)
	});
}

function decodeJwtExpMs(token) {
	try {
		const parts = String(token || '').split('.');
		if (parts.length !== 3) return null;
		let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
		while (b64.length % 4) b64 += '=';
		const payload = JSON.parse(atob(b64));
		const exp = Number(payload?.exp);
		if (!Number.isFinite(exp) || exp <= 0) return null;
		return exp * 1000;
	} catch {
		return null;
	}
}

function computeResendExpiresAt(accessToken, expiresInRaw) {
	const expiresInSec = Number(expiresInRaw) > 0 ? Number(expiresInRaw) : 900;
	const fromExpiresIn = Date.now() + expiresInSec * 1000;
	const jwtExpMs = decodeJwtExpMs(accessToken);
	return jwtExpMs ? Math.min(fromExpiresIn, jwtExpMs) : fromExpiresIn;
}

function providerSecret(c) {
	return c.env.resend_token_secret || c.env.RESEND_TOKEN_SECRET || c.env.jwt_secret;
}

async function encryptedToken(c, token) {
	const secret = providerSecret(c);
	if (!secret) throw new BizError('Resend token secret is not configured', 500);
	return secretCrypto.encrypt(secret, token);
}

async function decryptedToken(c, payload) {
	const secret = providerSecret(c);
	if (!secret) throw new BizError('Resend token secret is not configured', 500);
	try {
		return await secretCrypto.decrypt(secret, payload);
	} catch {
		throw new BizError('Stored Resend token is invalid. Please set it again.', 400);
	}
}

async function validateDomainByToken(domain, apiKey) {
	const response = await fetch(resendDomainUrl, {
		method: 'GET',
		redirect: 'error',
		signal: AbortSignal.timeout(12000),
		headers: { Authorization: `Bearer ${apiKey}` }
	});
	const data = await response.json().catch(() => ({}));
	if (!response.ok) {
		const message = String(data.message || data.error || `Resend request failed (${response.status})`);
		throw new BizError(message, 400);
	}
	const domainRows = Array.isArray(data.data) ? data.data : [];
	const row = domainRows.find(item => String(item?.name || '').toLowerCase() === domain.toLowerCase());
	if (!row) throw new BizError(`Domain ${domain} tidak ditemukan di akun Resend ini`, 400);
	const status = String(row.status || '').toLowerCase();
	if (status && ['temporary_failure', 'failed'].includes(status)) {
		throw new BizError(`Domain ${domain} belum siap dipakai (${row.status})`, 400);
	}
	return row;
}

async function ensureManualTable(c) {
	await c.env.db.prepare('CREATE TABLE IF NOT EXISTS resend_manual (domain TEXT PRIMARY KEY, token TEXT NOT NULL, updated_at INTEGER NOT NULL)')
		.run();
}

function credentials(data, clientId, previousGrant = null) {
	const accessToken = data?.access_token;
	const refreshToken = data?.refresh_token || previousGrant?.refreshToken || '';
	if (!accessToken || !refreshToken) {
		throw new BizError('Invalid Resend token response');
	}
	return JSON.stringify({
		accessToken,
		refreshToken,
		expiresAt: computeResendExpiresAt(accessToken, data?.expires_in),
		clientId,
		...(typeof previousGrant?.domainVerified === 'boolean' ? { domainVerified: previousGrant.domainVerified } : {}),
		...(previousGrant?.domainCheckNote ? { domainCheckNote: previousGrant.domainCheckNote } : {}),
	});
}

const resendOAuthService = {
	clientMetadata(c) {
		const origin = originFor(c);
		const clientId = `${origin}/api/oauth/resend/client-metadata`;
		let clientName = 'konekin.email';
		try {
			const rawDomain = typeof c.env.domain === 'string' ? JSON.parse(c.env.domain) : c.env.domain;
			if (Array.isArray(rawDomain) && rawDomain[0]) {
				clientName = String(rawDomain[0]).replace(/^@/, '').trim() || clientName;
			}
		} catch {}
		return {
			client_id: clientId,
			client_name: clientName,
			client_uri: origin,
			redirect_uris: [`${origin}/api/oauth/resend/callback`],
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			scope: 'emails:send'
		};
	},

	async start(c, domain) {
		await checkDomain(c, domain);

		const origin = originFor(c);
		if (!origin.startsWith('https://')) {
			throw new BizError('Resend OAuth memerlukan HTTPS.', 400);
		}

		const state = randomBase64Url();
		const verifier = randomBase64Url(48);
		const challenge = await createChallenge(verifier);
		const clientId = `${origin}/api/oauth/resend/client-metadata`;
		const redirectUri = `${origin}/api/oauth/resend/callback`;
		const sessionState = await createChallenge(c.req.header('Authorization') + state);
		await c.env.db.batch([
			c.env.db.prepare('DELETE FROM resend_connect WHERE expires <= ?').bind(Date.now()),
			c.env.db.prepare('INSERT INTO resend_connect VALUES (?, ?, ?, ?)').bind(sessionState, domain, verifier, Date.now() + 600000)
		]);

		const authorizeUrl = new URL('https://api.resend.com/oauth/authorize');
		authorizeUrl.search = new URLSearchParams({
			client_id: clientId,
			response_type: 'code',
			redirect_uri: redirectUri,
			scope: 'emails:send',
			state,
			code_challenge: challenge,
			code_challenge_method: 'S256'
		}).toString();

		return { authorizationUrl: authorizeUrl.toString() };
	},

	// The popup only returns the code. Exchange it in the authenticated admin session.
	callback(c) {
		return c.html(`<!doctype html><meta charset="utf-8"><title>Webmail</title><p>Return to webmail.</p><script>
		const q = new URLSearchParams(location.search);
		history.replaceState(null, '', location.pathname);
		window.opener?.postMessage({type:'cloud-mail-resend-oauth',code:q.get('code'),state:q.get('state')}, location.origin);
		</script>`, 200, {'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
	},

	async finish(c, {code, state}) {
		requireAdmin(c);
		if (!code || !state) throw new BizError('Resend authorization was cancelled', 400);
		const sessionState = await createChallenge(c.req.header('Authorization') + state);
		const pending = await c.env.db.prepare('DELETE FROM resend_connect WHERE state=? AND expires>? RETURNING domain, verifier')
			.bind(sessionState, Date.now()).first();
		if (!pending) throw new BizError('Resend connection expired. Please connect again.', 400);
		await checkDomain(c, pending.domain);
		const metadata = this.clientMetadata(c);
		const response = await tokenRequest({ grant_type: 'authorization_code', client_id: metadata.client_id,
			code, redirect_uri: metadata.redirect_uris[0], code_verifier: pending.verifier });
		if (!response.ok) throw new BizError('Resend authorization failed');
		await ensureManualTable(c);
		await c.env.db.prepare('DELETE FROM resend_manual WHERE domain=?').bind(pending.domain).run();
		await c.env.db.prepare('INSERT OR REPLACE INTO resend_grant(domain,credentials) VALUES (?,?)')
			.bind(pending.domain, credentials(await response.json(), metadata.client_id)).run();
		const currentSetting = await settingService.query(c);
		if (currentSetting.send !== 0) {
			await settingService.set(c, { send: 0 });
		}
	},

	async accessToken(c, domain, options = {}) {
		const db = c.env.db;
		const normalizedDomain = String(domain || '').trim().toLowerCase().replace(/^@/, '');
		const forceRefresh = Boolean(options?.forceRefresh);
		await ensureManualTable(c);
		const manualRow = await db.prepare('SELECT token FROM resend_manual WHERE LOWER(domain)=?').bind(normalizedDomain).first();
		if (manualRow?.token) return await decryptedToken(c, manualRow.token);

		const row = await db.prepare('SELECT domain, credentials FROM resend_grant WHERE LOWER(domain)=? LIMIT 1').bind(normalizedDomain).first();
		if (!row) return null;
		const storedDomain = row.domain;
		const grant = JSON.parse(row.credentials);
		const isApiKey = grant.clientId === 'api-key' || !grant.refreshToken;
		if (isApiKey) {
			return grant.accessToken || null;
		}
		if (!forceRefresh && grant.expiresAt > Date.now() + 60000) {
			return grant.accessToken;
		}

		// D1 serializes rotation across Worker isolates. A stale writer cannot overwrite a reconnection.
		const lease = crypto.randomUUID();
		const locked = await db.prepare('UPDATE resend_grant SET lease=?, lease_until=? WHERE domain=? AND credentials=? AND COALESCE(lease_until, 0)<?')
			.bind(lease, Date.now() + 60000, storedDomain, row.credentials, Date.now()).run();
		if (!locked.meta.changes) {
			// Wait briefly for concurrent isolate refresh to finish, then re-read the freshly rotated token
			await new Promise((resolve) => setTimeout(resolve, 700));
			const retryRow = await db.prepare('SELECT credentials FROM resend_grant WHERE LOWER(domain)=? LIMIT 1').bind(normalizedDomain).first();
			if (retryRow?.credentials && retryRow.credentials !== row.credentials) {
				const refreshedGrant = JSON.parse(retryRow.credentials);
				if (refreshedGrant?.accessToken && refreshedGrant.expiresAt > Date.now() + 30000) {
					return refreshedGrant.accessToken;
				}
			}
			throw new BizError('Resend connection is refreshing. Please retry shortly.');
		}
		try {
			const response = await tokenRequest({
				grant_type: 'refresh_token',
				client_id: grant.clientId,
				refresh_token: grant.refreshToken,
			});
			const data = await response.json().catch(() => ({}));
			if (!response.ok) {
				if (data?.error === 'invalid_grant') {
					await db.prepare('DELETE FROM resend_grant WHERE domain=? AND lease=?').bind(storedDomain, lease).run();
				}
				const detail = String(data?.error_description || data?.error || `HTTP ${response.status}`).slice(0, 140);
				throw new BizError(`Unable to refresh Resend authorization (${detail}). Silakan hubungkan ulang Resend.`);
			}
			const nextCredentials = credentials(data, grant.clientId, grant);
			const saved = await db.prepare('UPDATE resend_grant SET credentials=?, lease=NULL, lease_until=0 WHERE domain=? AND lease=?')
				.bind(nextCredentials, storedDomain, lease).run();
			if (!saved.meta.changes) throw new BizError('Resend connection changed. Please retry.');
			return data.access_token;
		} finally {
			await db.prepare('UPDATE resend_grant SET lease=NULL, lease_until=0 WHERE domain=? AND lease=?').bind(storedDomain, lease).run();
		}
	},

	async disconnect(c, domain) {
		await checkDomain(c, domain);
		await ensureManualTable(c);
		await c.env.db.prepare('DELETE FROM resend_manual WHERE domain=?').bind(domain).run();
		const row = await c.env.db.prepare('SELECT credentials FROM resend_grant WHERE domain=?').bind(domain).first();
		if (!row) return;
		const grant = JSON.parse(row.credentials);
		const response = await fetch('https://api.resend.com/oauth/revoke', {method:'POST', redirect:'error',
			body:new URLSearchParams({client_id:grant.clientId, token:grant.refreshToken, token_type_hint:'refresh_token'})});
		if (!response.ok) throw new BizError('Could not revoke Resend access. Please retry.');
		await c.env.db.prepare('DELETE FROM resend_grant WHERE domain=? AND credentials=?').bind(domain, row.credentials).run();
	},

	async upsertManual(c, { domain, apiKey }) {
		const normalizedDomain = String(domain || '').trim().toLowerCase().replace(/^@/, '');
		await checkDomain(c, normalizedDomain);
		await ensureManualTable(c);
		const token = String(apiKey || '').trim();
		if (!token) throw new BizError('Resend API key wajib diisi', 400);
		if (token.startsWith('xkeysib-') || token.startsWith('xsmtpsib-')) {
			throw new BizError('Key tersebut terlihat seperti key Brevo, bukan API Key Resend (re_...).', 400);
		}
		let domainVerified = null;
		let domainCheckNote = null;
		try {
			const row = await validateDomainByToken(normalizedDomain, token);
			const st = String(row?.status || '').toLowerCase();
			domainVerified = st === 'verified';
			if (!domainVerified) {
				domainCheckNote = `Domain ${normalizedDomain} berstatus "${row?.status || 'pending'}" di Resend. Selesaikan verifikasi DNS di Resend.`;
			}
		} catch (err) {
			// Sending-only Resend keys may return 401/403 on GET /domains; validate key format and allow saving with note.
			const msg = String(err?.message || '');
			if (/restricted|permission|not authorized|only send/i.test(msg)) {
				domainVerified = null;
				domainCheckNote = `API Key bertipe Sending Access. Pastikan domain ${normalizedDomain} sudah terverifikasi di Resend.`;
			} else {
				throw err;
			}
		}
		const stored = JSON.stringify({
			accessToken: token,
			refreshToken: '',
			expiresAt: 4102444800000,
			clientId: 'api-key',
			domainVerified,
			domainCheckNote,
		});
		await c.env.db.batch([
			c.env.db.prepare('DELETE FROM resend_manual WHERE LOWER(domain)=?').bind(normalizedDomain),
			c.env.db.prepare('INSERT OR REPLACE INTO resend_grant(domain, credentials) VALUES (?, ?)').bind(normalizedDomain, stored),
		]);
		const currentSetting = await settingService.query(c);
		if (currentSetting.send !== 0) {
			await settingService.set(c, { send: 0 });
		}
		return { domainVerified, domainCheckNote };
	},

	async testManual(c, { domain, apiKey }) {
		await checkDomain(c, domain);
		await ensureManualTable(c);
		let token = String(apiKey || '').trim();
		if (!token) {
			const row = await c.env.db.prepare('SELECT token FROM resend_manual WHERE domain=?').bind(domain).first();
			if (!row?.token) throw new BizError('Resend API key belum dikonfigurasi untuk domain ini', 400);
			token = await decryptedToken(c, row.token);
		}
		const domainRow = await validateDomainByToken(domain, token);
		return { status: domainRow.status || 'unknown' };
	}
};

export default resendOAuthService;
