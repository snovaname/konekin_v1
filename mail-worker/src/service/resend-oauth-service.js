import BizError from '../error/biz-error';
import settingService from './setting-service';

const tokenUrl = 'https://api.resend.com/oauth/token';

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
		method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
		body: new URLSearchParams(params)
	});
}

function credentials(data, clientId) {
	if (!data.access_token || !data.refresh_token || !Number(data.expires_in)) {
		throw new BizError('Invalid Resend token response');
	}
	return JSON.stringify({ accessToken: data.access_token, refreshToken: data.refresh_token,
		expiresAt: Date.now() + data.expires_in * 1000, clientId });
}

const resendOAuthService = {
	clientMetadata(c) {
		const origin = originFor(c);
		const clientId = `${origin}/api/oauth/resend/client-metadata`;
		return {
			client_id: clientId,
			client_name: 'Cloud Mail',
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
			throw new BizError('Resend OAuth requires Cloud Mail to be served over HTTPS.', 400);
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
		return c.html(`<!doctype html><meta charset="utf-8"><title>Cloud Mail</title><p>Return to Cloud Mail.</p><script>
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
		await c.env.db.prepare('INSERT OR REPLACE INTO resend_grant(domain,credentials) VALUES (?,?)')
			.bind(pending.domain, credentials(await response.json(), metadata.client_id)).run();
	},

	async accessToken(c, domain) {
		const db = c.env.db;
		const row = await db.prepare('SELECT credentials FROM resend_grant WHERE domain=?').bind(domain).first();
		if (!row) return null;
		const grant = JSON.parse(row.credentials);
		if (grant.expiresAt > Date.now() + 60000) return grant.accessToken;

		// D1 serializes rotation across Worker isolates. A stale writer cannot overwrite a reconnection.
		const lease = crypto.randomUUID();
		const locked = await db.prepare('UPDATE resend_grant SET lease=?, lease_until=? WHERE domain=? AND credentials=? AND lease_until<?')
			.bind(lease, Date.now()+60000, domain, row.credentials, Date.now()).run();
		if (!locked.meta.changes) throw new BizError('Resend connection is refreshing. Please retry shortly.');
		try {
			const response = await tokenRequest({grant_type:'refresh_token', client_id:grant.clientId, refresh_token:grant.refreshToken});
			const data = await response.json();
			if (!response.ok) {
				if (data.error === 'invalid_grant') await db.prepare('DELETE FROM resend_grant WHERE domain=? AND lease=?').bind(domain, lease).run();
				throw new BizError('Unable to refresh Resend authorization. Check the connection.');
			}
			const saved = await db.prepare('UPDATE resend_grant SET credentials=?, lease=NULL, lease_until=0 WHERE domain=? AND lease=?')
				.bind(credentials(data, grant.clientId), domain, lease).run();
			if (!saved.meta.changes) throw new BizError('Resend connection changed. Please retry.');
			return data.access_token;
		} finally {
			await db.prepare('UPDATE resend_grant SET lease=NULL, lease_until=0 WHERE domain=? AND lease=?').bind(domain, lease).run();
		}
	},

	async disconnect(c, domain) {
		await checkDomain(c, domain);
		const row = await c.env.db.prepare('SELECT credentials FROM resend_grant WHERE domain=?').bind(domain).first();
		if (!row) return;
		const grant = JSON.parse(row.credentials);
		const response = await fetch('https://api.resend.com/oauth/revoke', {method:'POST', redirect:'error',
			body:new URLSearchParams({client_id:grant.clientId, token:grant.refreshToken, token_type_hint:'refresh_token'})});
		if (!response.ok) throw new BizError('Could not revoke Resend access. Please retry.');
		await c.env.db.prepare('DELETE FROM resend_grant WHERE domain=? AND credentials=?').bind(domain, row.credentials).run();
	}
};

export default resendOAuthService;
