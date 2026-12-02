import BizError from '../error/biz-error';
import settingService from './setting-service';

const tokenUrl = 'https://oauth.brevo.com/realms/partner/oauth/token';
const authorizeUrl = 'https://oauth.brevo.com/realms/partner/oauth/authorize';
const defaultScope = 'transactional.email:write';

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

function clientConfig(c) {
	const clientId = c.env.brevo_oauth_client_id || c.env.BREVO_OAUTH_CLIENT_ID;
	const clientSecret = c.env.brevo_oauth_client_secret || c.env.BREVO_OAUTH_CLIENT_SECRET;
	if (!clientId) throw new BizError('Brevo OAuth client is not configured', 400);
	return { clientId, clientSecret };
}

async function checkDomain(c, domain) {
	requireAdmin(c);
	const { domainList } = await settingService.query(c);
	if (!domainList.includes('@' + domain)) throw new BizError('Invalid sender domain', 400);
}

function credentials(data, clientId) {
	if (!data.access_token || !data.refresh_token || !Number(data.expires_in)) {
		throw new BizError('Invalid Brevo token response');
	}
	return JSON.stringify({
		accessToken: data.access_token,
		refreshToken: data.refresh_token,
		expiresAt: Date.now() + data.expires_in * 1000,
		clientId
	});
}

function callbackPage(c) {
	return c.html(`<!doctype html><meta charset="utf-8"><title>Cloud Mail</title><p>Return to Cloud Mail.</p><script>
		const q = new URLSearchParams(location.search);
		history.replaceState(null, '', location.pathname);
		window.opener?.postMessage({type:'cloud-mail-brevo-oauth',code:q.get('code'),state:q.get('state'),error:q.get('error')}, location.origin);
	</script>`, 200, { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
}

const brevoOAuthService = {
	async start(c, domain) {
		await checkDomain(c, domain);
		const origin = originFor(c);
		if (!origin.startsWith('https://')) throw new BizError('Brevo OAuth requires HTTPS.', 400);

		const { clientId } = clientConfig(c);
		const state = randomBase64Url();
		const verifier = randomBase64Url(48);
		const challenge = await createChallenge(verifier);
		const sessionState = await createChallenge(c.req.header('Authorization') + state);
		await c.env.db.batch([
			c.env.db.prepare('DELETE FROM brevo_connect WHERE expires <= ?').bind(Date.now()),
			c.env.db.prepare('INSERT INTO brevo_connect VALUES (?, ?, ?, ?)').bind(sessionState, domain, verifier, Date.now() + 600000)
		]);

		const redirectUri = `${origin}/api/oauth/brevo/callback`;
		const url = new URL(authorizeUrl);
		url.search = new URLSearchParams({
			response_type: 'code',
			client_id: clientId,
			redirect_uri: redirectUri,
			scope: defaultScope,
			state,
			code_challenge: challenge,
			code_challenge_method: 'S256'
		}).toString();

		return { authorizationUrl: url.toString() };
	},

	callback(c) {
		return callbackPage(c);
	},

	async finish(c, { code, state, error }) {
		requireAdmin(c);
		if (error) throw new BizError('Brevo authorization was cancelled', 400);
		if (!code || !state) throw new BizError('Brevo authorization was cancelled', 400);

		const { clientId, clientSecret } = clientConfig(c);
		const sessionState = await createChallenge(c.req.header('Authorization') + state);
		const pending = await c.env.db.prepare('DELETE FROM brevo_connect WHERE state=? AND expires>? RETURNING domain, verifier')
			.bind(sessionState, Date.now()).first();
		if (!pending) throw new BizError('Brevo connection expired. Please connect again.', 400);

		await checkDomain(c, pending.domain);
		const body = new URLSearchParams({
			grant_type: 'authorization_code',
			client_id: clientId,
			code,
			redirect_uri: `${originFor(c)}/api/oauth/brevo/callback`,
			code_verifier: pending.verifier
		});
		if (clientSecret) body.set('client_secret', clientSecret);
		const response = await fetch(tokenUrl, {
			method: 'POST',
			redirect: 'error',
			signal: AbortSignal.timeout(12000),
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body
		});
		if (!response.ok) throw new BizError('Brevo authorization failed');
		const data = await response.json();
		await c.env.db.prepare('INSERT OR REPLACE INTO brevo_grant(domain,credentials) VALUES (?,?)')
			.bind(pending.domain, credentials(data, clientId)).run();
	},

	async accessToken(c, domain) {
		const row = await c.env.db.prepare('SELECT credentials FROM brevo_grant WHERE domain=?').bind(domain).first();
		if (!row) return null;
		const grant = JSON.parse(row.credentials);
		if (grant.expiresAt > Date.now() + 60000) return grant.accessToken;

		const lease = crypto.randomUUID();
		const db = c.env.db;
		const locked = await db.prepare('UPDATE brevo_grant SET lease=?, lease_until=? WHERE domain=? AND credentials=? AND lease_until<?')
			.bind(lease, Date.now() + 60000, domain, row.credentials, Date.now()).run();
		if (!locked.meta?.changes) throw new BizError('Brevo connection is refreshing. Please retry shortly.');

		try {
			const { clientSecret } = clientConfig(c);
			const body = new URLSearchParams({
				grant_type: 'refresh_token',
				client_id: grant.clientId,
				refresh_token: grant.refreshToken
			});
			if (clientSecret) body.set('client_secret', clientSecret);
			const response = await fetch(tokenUrl, {
				method: 'POST',
				redirect: 'error',
				signal: AbortSignal.timeout(12000),
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body
			});
			const data = await response.json().catch(() => ({}));
			if (!response.ok) {
				if (data.error === 'invalid_grant') {
					await db.prepare('DELETE FROM brevo_grant WHERE domain=? AND lease=?').bind(domain, lease).run();
				}
				throw new BizError('Unable to refresh Brevo authorization. Check the connection.');
			}
			const saved = await db.prepare('UPDATE brevo_grant SET credentials=?, lease=NULL, lease_until=0 WHERE domain=? AND lease=?')
				.bind(credentials(data, grant.clientId), domain, lease).run();
			if (!saved.meta?.changes) throw new BizError('Brevo connection changed. Please retry.');
			return data.access_token;
		} finally {
			await db.prepare('UPDATE brevo_grant SET lease=NULL, lease_until=0 WHERE domain=? AND lease=?').bind(domain, lease).run();
		}
	},

	async disconnect(c, domain) {
		await checkDomain(c, domain);
		await c.env.db.prepare('DELETE FROM brevo_grant WHERE domain=?').bind(domain).run();
	}
};

export default brevoOAuthService;
