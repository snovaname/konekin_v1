import app from '../hono/hono';
import result from '../model/result';
import settingService from '../service/setting-service';

app.put('/setting/set', async (c) => {
	await settingService.set(c, await c.req.json());
	return c.json(result.ok());
});

app.get('/setting/query', async (c) => {
	const setting = await settingService.get(c);
	let resendDomains = [];
	let brevoDomains = [];
	try {
		const grants = await c.env.db.prepare('SELECT domain FROM resend_grant ORDER BY domain').all();
		resendDomains = (grants.results || []).map(row => row.domain);
	} catch (error) {
		console.warn(`load resend grants skipped: ${error.message}`);
	}
	try {
		const grants = await c.env.db.prepare('SELECT domain FROM brevo_grant ORDER BY domain').all();
		brevoDomains = (grants.results || []).map(row => row.domain);
	} catch (error) {
		console.warn(`load brevo grants skipped: ${error.message}`);
	}
	return c.json(result.ok({ ...setting, resendDomains, brevoDomains }));
});

app.get('/setting/websiteConfig', async (c) => {
	const setting = await settingService.websiteConfig(c);
	return c.json(result.ok(setting));
})

app.put('/setting/setBackground', async (c) => {
	const key = await settingService.setBackground(c, await c.req.json());
	return c.json(result.ok(key));
});

app.delete('/setting/deleteBackground', async (c) => {
	await settingService.deleteBackground(c);
	return c.json(result.ok());
});

app.put('/setting/setBlacklist', async (c) => {
	const setting = await settingService.setBlacklist(c, await c.req.json());
	return c.json(result.ok(setting));
})
