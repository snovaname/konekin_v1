import app from '../hono/hono';
import result from '../model/result';
import brevoOAuthService from '../service/brevo-oauth-service';

app.get('/oauth/brevo/callback', c => brevoOAuthService.callback(c));

app.post('/setting/brevoOAuth/start', async c => {
	const data = await brevoOAuthService.start(c, (await c.req.json()).domain);
	return c.json(result.ok(data));
});

app.post('/setting/brevoOAuth/finish', async c => {
	await brevoOAuthService.finish(c, await c.req.json());
	return c.json(result.ok());
});

app.delete('/setting/brevoOAuth', async c => {
	await brevoOAuthService.disconnect(c, c.req.query('domain'));
	return c.json(result.ok());
});
