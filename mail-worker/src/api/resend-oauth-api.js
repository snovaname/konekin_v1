import app from '../hono/hono';
import result from '../model/result';
import resendOAuthService from '../service/resend-oauth-service';

app.get('/oauth/resend/client-metadata', c => {
	return c.json(resendOAuthService.clientMetadata(c), 200, {
		'Cache-Control': 'no-store'
	});
});

app.get('/oauth/resend/callback', c => resendOAuthService.callback(c));

app.post('/setting/resendOAuth/start', async c => {
	const data = await resendOAuthService.start(c, (await c.req.json()).domain);
	return c.json(result.ok(data));
});

app.post('/setting/resendOAuth/finish', async c => {
	await resendOAuthService.finish(c, await c.req.json());
	return c.json(result.ok());
});

app.delete('/setting/resendOAuth', async c => {
	await resendOAuthService.disconnect(c, c.req.query('domain'));
	return c.json(result.ok());
});
