import http from '@/axios/index.js';

export function settingSet(setting) {
    return http.put('/setting/set', setting)
}

export function settingQuery() {
    return http.get('/setting/query')
}

export function resendOAuthStart(domain) {
    return http.post('/setting/resendOAuth/start', {domain})
}

export function resendOAuthFinish(code, state) {
    return http.post('/setting/resendOAuth/finish', {code, state})
}

export function resendOAuthDisconnect(domain) {
    return http.delete('/setting/resendOAuth', {params: {domain}})
}

export function brevoOAuthStart(domain) {
    return http.post('/setting/brevoOAuth/start', {domain})
}

export function brevoOAuthFinish(code, state, error = '') {
    return http.post('/setting/brevoOAuth/finish', {code, state, error})
}

export function brevoOAuthDisconnect(domain) {
    return http.delete('/setting/brevoOAuth', {params: {domain}})
}

export function websiteConfig() {
    return http.get('/setting/websiteConfig')
}

export function setBackground(background) {
    return http.put('/setting/setBackground',{background})
}

export function deleteBackground() {
    return http.delete('/setting/deleteBackground')
}

export function setBlackList(params) {
    return http.put('/setting/setBlacklist', params)
}
