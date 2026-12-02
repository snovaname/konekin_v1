import http from '@/axios/index.js'

export function analysisEcharts(timeZone, refresh = false) {
    return http.get('/analysis/echarts', {params: {timeZone, refresh: refresh ? 'true' : undefined}});
}