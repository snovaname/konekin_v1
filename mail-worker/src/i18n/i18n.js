import i18next from 'i18next';
import id from './id.js'
import en from './en.js'
import app from '../hono/hono';

app.use('*', async (c, next) => {
	const requestedLanguage = c.req.header('accept-language')?.split('-')[0] || 'en'
	const lang = requestedLanguage === 'zh' ? 'id' : requestedLanguage
	i18next.init({
		lng: lang,
	});
	return await next()
})

const resources = {
	en: {
		translation: en
	},
	id: {
		translation: id,
	},
};

i18next.init({
	fallbackLng: 'en',
	resources,
});

export const t = (key, values) => i18next.t(key, values)

export default i18next;
