<template>
  <div v-if="analysisLoading" class="analysis-loading">
    <loading/>
  </div>
  <el-scrollbar v-else class="analysis-scroll" style="height: 100%;">
    <div class="analysis" :key="boxKey">
      <div class="dashboard-heading">
        <div>
          <h1>{{ $t('analytics') }}</h1>
          <p>{{ $t('analyticsSubtitle') }}</p>
        </div>
        <div class="dashboard-actions">
          <el-select v-model="chartRange" class="period-select" :aria-label="$t('last15Days')">
            <el-option :label="$t('last7Days')" :value="7" />
            <el-option :label="$t('last15Days')" :value="15" />
          </el-select>
          <el-button :loading="refreshing" @click="loadAnalytics(true)">
            <Icon v-if="!refreshing" icon="lucide:refresh-cw" width="16" height="16" />
            {{ $t('refresh') }}
          </el-button>
        </div>
      </div>
      <div class="number">
        <div class="number-item" role="link" tabindex="0" @click="router.push({name: 'email'})" @keyup.enter="router.push({name: 'email'})">
          <div class="top">
            <div class="left">
              <div>{{ $t('totalReceived') }}</div>
              <div>
                <el-statistic :formatter="value => Math.round(value)" :value="receiveData"/>
              </div>
            </div>
            <div class="right">
              <div class="count-icon">
                <Icon icon="lucide:mail-open" width="22" height="22"></Icon>
              </div>
            </div>
          </div>
          <div class="delete-ratio">
            <div>{{ $t('active') }} <span class="normal">{{ numberCount.normalReceiveTotal }}</span></div>
            <div>{{ $t('deleted') }} <span class="deleted">{{ numberCount.delReceiveTotal }}</span></div>
          </div>
        </div>
        <div class="number-item" role="link" tabindex="0" @click="router.push({name: 'send'})" @keyup.enter="router.push({name: 'send'})">
          <div class="top">
            <div class="left">
              <div>{{ $t('totalSent') }}</div>
              <div>
                <el-statistic :formatter="value => Math.round(value)" :value="sendData"/>
              </div>
            </div>
            <div class="right">
              <div class="count-icon">
                <Icon icon="lucide:send" width="22" height="22"></Icon>
              </div>
            </div>
          </div>
          <div class="delete-ratio">
            <div>{{ $t('active') }} <span class="normal">{{ numberCount.normalSendTotal }}</span></div>
            <div>{{ $t('deleted') }} <span class="deleted">{{ numberCount.delSendTotal }}</span></div>
          </div>
        </div>
        <div class="number-item" role="link" tabindex="0" @click="openMailboxes" @keyup.enter="openMailboxes">
          <div class="top">
            <div class="left">
              <div>{{ $t('totalMailboxes') }}</div>
              <div>
                <el-statistic :formatter="value => Math.round(value)" :value="accountData"/>
              </div>
            </div>
            <div class="right">
              <div class="count-icon">
                <Icon icon="lucide:inbox" width="22" height="22"></Icon>
              </div>
            </div>
          </div>
          <div class="delete-ratio">
            <div>{{ $t('active') }} <span class="normal">{{ numberCount.normalAccountTotal }}</span></div>
            <div>{{ $t('deleted') }} <span class="deleted">{{ numberCount.delAccountTotal }}</span></div>
          </div>
        </div>
        <div class="number-item" role="link" tabindex="0" @click="router.push({name: 'user'})" @keyup.enter="router.push({name: 'user'})">
          <div class="top">
            <div class="left">
              <div>{{ $t('totalUsers') }}</div>
              <div>
                <el-statistic :formatter="value => Math.round(value)" :value="userData"/>
              </div>
            </div>
            <div class="right">
              <div class="count-icon">
                <Icon icon="lucide:users-round" width="22" height="22"></Icon>
              </div>
            </div>
          </div>
          <div class="delete-ratio">
            <div>{{ $t('active') }} <span class="normal">{{ numberCount.normalUserTotal }}</span></div>
            <div>{{ $t('deleted') }} <span class="deleted">{{ numberCount.delUserTotal }}</span></div>
          </div>
        </div>
      </div>
      <div class="picture">
        <div class="picture-item">
          <div class="title" style="display: flex;justify-content: space-between;">
            <span>{{ $t('emailSource') }}</span>
            <span class="source-button" v-if="false">
              <el-radio-group v-model="checkedSourceType">
                <el-radio-button label="发件人" value="sender"/>
                <el-radio-button label="邮箱" value="email"/>
              </el-radio-group>
            </span>
          </div>
          <div class="sender-pie">

          </div>
        </div>
        <div class="picture-item">
          <div class="title">{{ $t('userGrowth') }}</div>
          <div class="increase-line">

          </div>
        </div>
      </div>
      <div class="picture-cs">
        <div class="picture-cs-item">
          <div class="title">{{ $t('emailGrowth') }}</div>
          <div class="email-column"></div>
        </div>
        <div class="picture-cs-item">
          <div class="title">{{ $t('sentToday') }}</div>
          <div class="send-count"></div>
        </div>
      </div>
    </div>
  </el-scrollbar>
</template>

<script setup>
import {Icon} from "@iconify/vue";
import {useTransition} from "@vueuse/core";
import {defineOptions, onActivated, onDeactivated, onMounted, reactive, ref, watch, computed} from "vue";
import echarts from "@/echarts/index.js";
import dayjs from "dayjs";
import {analysisEcharts} from "@/request/analysis.js";
import {useUiStore} from "@/store/ui.js";
import {debounce} from "lodash-es";
import loading from "@/components/loading/index.vue";
import {useRoute, useRouter} from "vue-router";
import {useI18n} from 'vue-i18n';

defineOptions({
  name: 'analysis'
})

const {t} = useI18n();
const route = useRoute();
const router = useRouter();
const uiStore = useUiStore()
const checkedSourceType = ref('sender')
const receiveTotal = ref(0)
const sendTotal = ref(0)
const accountTotal = ref(0)
const userTotal = ref(0)
const analysisLoading = ref(true)
const refreshing = ref(false)
const chartRange = ref(15)

const numberCount = reactive({
  normalReceiveTotal: 0,
  normalSendTotal: 0,
  normalAccountTotal: 0,
  normalUserTotal: 0,
  delReceiveTotal: 0,
  delSendTotal: 0,
  delAccountTotal: 0,
  delUserTotal: 0
})


const receiveData = useTransition(receiveTotal, {
  duration: 1500,
})

const sendData = useTransition(sendTotal, {
  duration: 1500,
})

const accountData = useTransition(accountTotal, {
  duration: 1500,
})

const userData = useTransition(userTotal, {
  duration: 1500,
})

const senderData = ref(null)
const userLineData = reactive({
  xdata: [],
  sdata: []
})

const emailColumnData = {
  receiveData: [],
  sendData: [],
  daysData: []
}

const topic = computed(() => ({
  color: uiStore.dark ? '#FAFAFA' : '#18181B',
  background: uiStore.dark ? '#09090B' : '#FFFFFF',
  borderColor: uiStore.dark ? '#18181B' : '#FFFFFF',
  scaleLineColor: uiStore.dark ? '#27272A' : '#E4E4E7',
  crossColor: uiStore.dark ? '#52525B' : '#A1A1AA',
  axisColor: uiStore.dark ? '#A1A1AA' : '#71717A',
  splitLineColor: uiStore.dark ? '#27272A' : '#E4E4E7',
  gaugeSplitLine: uiStore.dark ? '#52525B' : '#A1A1AA',
  containerBackground: uiStore.dark ? '#27272A' : '#E4E4E7',
  chartPrimary: uiStore.dark ? '#FAFAFA' : '#18181B',
  chartSecondary: uiStore.dark ? '#71717A' : '#A1A1AA',
  chartAreaStart: uiStore.dark ? 'rgba(250, 250, 250, 0.18)' : 'rgba(24, 24, 27, 0.14)',
  chartAreaEnd: uiStore.dark ? 'rgba(250, 250, 250, 0.01)' : 'rgba(24, 24, 27, 0.01)',
  chartPalette: uiStore.dark
    ? ['#FAFAFA', '#D4D4D8', '#A1A1AA', '#71717A', '#52525B', '#3F3F46']
    : ['#18181B', '#3F3F46', '#52525B', '#71717A', '#A1A1AA', '#D4D4D8'],
  chartBarPrimary: uiStore.dark ? '#D4D4D8' : '#27272A',
  chartBarSecondary: uiStore.dark ? '#52525B' : '#A1A1AA'
}))
let daySendTotal = 0
let leaveWidth = 0
let senderPie = null
let increaseLine = null
let emailColumn = null
let sendGauge = null
let first = true
let boxKey = ref(0)
let senderPieLeft = window.innerWidth < 500 ? `${window.innerWidth - 110}` : '72%'
let analysisDark = uiStore.dark

onMounted(() => {
  void loadAnalytics()
})

async function loadAnalytics(forceRefresh = false) {
  if (refreshing.value) return

  refreshing.value = true
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const data = await analysisEcharts(timeZone, forceRefresh)

    receiveTotal.value = data.numberCount.receiveTotal
    sendTotal.value = data.numberCount.sendTotal
    accountTotal.value = data.numberCount.accountTotal
    userTotal.value = data.numberCount.userTotal
    numberCount.normalReceiveTotal = data.numberCount.normalReceiveTotal
    numberCount.normalSendTotal = data.numberCount.normalSendTotal
    numberCount.normalAccountTotal = data.numberCount.normalAccountTotal
    numberCount.normalUserTotal = data.numberCount.normalUserTotal
    numberCount.delReceiveTotal = data.numberCount.delReceiveTotal
    numberCount.delSendTotal = data.numberCount.delSendTotal
    numberCount.delAccountTotal = data.numberCount.delAccountTotal
    numberCount.delUserTotal = data.numberCount.delUserTotal
    senderData.value = data.receiveRatio.nameRatio.map(item => ({
      name: item.name || ' ',
      value: item.total
    }))

    userLineData.xdata = data.userDayCount.map(item => dayjs(item.date).format('M.D'))
    userLineData.sdata = data.userDayCount.map(item => item.total)
    emailColumnData.daysData = data.emailDayCount.receiveDayCount.map(item => dayjs(item.date).format('M.D'))
    emailColumnData.receiveData = data.emailDayCount.receiveDayCount.map(item => item.total)
    emailColumnData.sendData = data.emailDayCount.sendDayCount.map(item => item.total)
    daySendTotal = data.daySendTotal
    analysisLoading.value = false
    initPicture()
    first = false
  } catch (error) {
    console.error(error)
    analysisLoading.value = false
    ElMessage.error(t('reqFailErrorMsg'))
  } finally {
    refreshing.value = false
  }
}

const widthChange = debounce(initPicture, 500, {
  leading: false,
  trailing: true
})


watch(() => uiStore.asideShow, () => {
  if (window.innerWidth > 1024) {
    widthChange()
  }
})

watch(chartRange, () => initPicture())

function openMailboxes() {
  uiStore.accountShow = true
  router.push({name: 'email'})
}

onActivated(() => {
  if (first) return
  if (window.innerWidth !== leaveWidth && leaveWidth !== 0) {
    widthChange()
  } else if (!senderPie) {
    widthChange()
  } else if (analysisDark !== uiStore.dark) {
    initPicture()
    analysisDark = uiStore.dark
  }
})

onDeactivated(() => {
  leaveWidth = window.innerWidth
})

window.onresize = () => {
  setStyle()
  widthChange()
}

watch(() => uiStore.dark, () => {
  if (route.name !== 'analysis') return
  analysisDark = uiStore.dark
  initPicture()
})

function initPicture() {
  if (route.name !== 'analysis') return
  boxKey.value++
  setTimeout(() => {
    createSenderPie()
    createIncreaseLine()
    createEmailColumnChart();
    createSendGauge();
  })
}

function setStyle() {
  senderPieLeft = window.innerWidth < 500 ? `${window.innerWidth - 110}` : '72%'
  emailColumnData.barWidth = window.innerWidth > 767 ? '40%' : '60%'
}

const measureCtx = document.createElement('canvas').getContext('2d');
measureCtx.font = '12px sans-serif';

function truncateTextByWidth(text, maxWidth = 140) {

  let width = measureCtx.measureText(text).width;
  if (width <= maxWidth) return text;

  let result = '';
  for (let i = 0; i < text.length; i++) {
    result += text[i];
    if (measureCtx.measureText(result + '…').width > maxWidth) {
      return result.slice(0, -1) + '…';
    }
  }
  return text;
}

function createSenderPie() {

  if (senderPie) {
    senderPie.dispose()
  }
  senderPie = echarts.init(document.querySelector(".sender-pie"))
  let option = {
    tooltip: {
      trigger: 'item',
      textStyle: {
        color: topic.value.color
      },
      backgroundColor: topic.value.background,
      formatter: params => {
        return `${params.marker} ${params.name}： ${params.value} (${params.percent}%)`;
      }
    },
    legend: {
      type: 'scroll',
      orient: 'vertical',
      left: '10',
      top: '20',
      textStyle: {
        color: topic.value.color
      },
      formatter: function (name) {
        return truncateTextByWidth(name)
      }
    },
    series: [
      {
        data: senderData.value,
        name: '',
        type: 'pie',
        radius: ['40%', '65%'],
        center: [senderPieLeft, '45%'],
        avoidLabelOverlap: false,
        itemStyle: {
          borderRadius: 4,
          borderColor: topic.value.borderColor,
          borderWidth: 2
        },
        label: {
          show: false,
          position: 'outside', // 标签显示在外部
          formatter: '{d}%',  // 显示名称和占比
          color: topic.value.color,
          fontSize: 14  // 设置字体大小
        },
        emphasis: {
          label: {
            show: false,
            fontSize: 40,
            fontWeight: 'bold'
          }
        },
        labelLine: {
          show: true
        },
        color: topic.value.chartPalette
      }
    ]
  }
  senderPie.setOption(option)
}

function createIncreaseLine() {

  if (increaseLine) {
    increaseLine.dispose()
  }

  increaseLine = echarts.init(document.querySelector(".increase-line"))
  const chartXData = userLineData.xdata.slice(-chartRange.value)
  const chartSeriesData = userLineData.sdata.slice(-chartRange.value)

  let option = {
    tooltip: {
      trigger: 'axis', // 设置触发方式为 'axis'，在坐标轴上显示信息
      axisPointer: {
        type: 'cross', // 指示器的类型为交叉型，适用于折线图等
        crossStyle: {
          color: topic.value.crossColor// 设置指示器线的颜色
        },
        lineStyle: {
          color: topic.value.crossColor         // ← 竖线颜色
        },
        axis: 'x',
      },
      formatter: function (params) {
        let result = ''
        params.forEach(item => {
          result = `${item.marker} ${t('growthTotalUsers')} ${item.value}`;
        });
        return result;
      },
      backgroundColor: topic.value.background,  // 设置背景颜色
      borderColor: topic.value.splitLineColor,      // 设置边框颜色
      borderWidth: 1,           // 设置边框宽度
      padding: 10,              // 设置内边距
      textStyle: {
        color: topic.value.color,          // 设置文字颜色
      }
    },
    grid: {
      top: '8%',
      right: '20',
      left: '35',
      bottom: '35'
    },
    xAxis: {
      type: 'category',
      data: chartXData,
      axisTick: {
        show: false,
        alignWithLabel: false,  // 刻度线与标签对齐,
        lineStyle: {
          color: topic.value.axisColor,
        }
      },
      axisPointer: {
        label: {
          show: false
        }
      },
      axisLine: {
        lineStyle: {
          color: topic.value.axisColor,
          width: 1,
          type: 'solid'
        }
      },
      axisLabel: {
        color: topic.value.axisColor,
        formatter: function (value, index) {
          if (index === 0) {
            return '      ' + value;
          }
          if (index === chartXData.length - 1) {
            return value + '   '
          }
          return value;
        },

      },
      boundaryGap: false,
    },
    yAxis: {
      type: 'value',
      axisLabel: {
        color: topic.value.axisColor,
        margin: 5,
      },
      boundaryGap: [0, 0.1],
      max: (params) => {
        if (params.max < 8) {
          return 10
        }
      },
      axisLine: {
        show: true,
        lineStyle: {
          color: topic.value.axisColor,
          width: 1,
        }
      },
      axisPointer: {
        label: {
          show: true,
          formatter: (e) => {
            return Math.round(e.value)
          }
        }
      },
      splitLine: {
        show: true, // 显示网格线
        lineStyle: {
          type: 'dashed', // 设置网格线为虚线
          color: topic.value.scaleLineColor   // 设置虚线的颜色
        }
      }
    },
    series: [
      {

        data: chartSeriesData,
        type: 'line',
        smooth: 0.1,
        symbol: 'none',
        lineStyle: {
          color: topic.value.chartPrimary,
          width: 2.5
        },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            {
              offset: 0,
              color: topic.value.chartAreaStart
            },
            {
              offset: 1,
              color: topic.value.chartAreaEnd
            }
          ])
        },
        color: [topic.value.chartPrimary],
      }
    ]
  };
  increaseLine.setOption(option);

  let max = increaseLine.getModel().getComponent('yAxis', 0).axis.scale.getExtent()[1];

  let left = 35

  if (max > 99) left = 42
  if (max > 999) left = 51
  if (max > 9999) left = 58
  if (max > 99999) left = 66

  increaseLine.setOption({
    grid: {
      left: left
    }
  });
}

function createEmailColumnChart() {

  if (emailColumn) {
    emailColumn.dispose()
  }

  emailColumn = echarts.init(document.querySelector(".email-column"));
  const chartDaysData = emailColumnData.daysData.slice(-chartRange.value)
  const chartReceiveData = emailColumnData.receiveData.slice(-chartRange.value)
  const chartSendData = emailColumnData.sendData.slice(-chartRange.value)

  const option = {
    tooltip: {
      textStyle: {
        color: topic.value.color
      },
      backgroundColor: topic.value.background,
      formatter: function (params) {
        params.marker
        return `${params.marker} ${params.seriesName}: ${params.value}`
      }
    },
    legend: {
      data: [t('emailReceived'), t('emailSent')],
      top: '0',
      textStyle: {
        color: topic.value.color,  // 图例文字颜色
      }
    },
    grid: {
      left: '18',
      right: '18',
      bottom: '15',
      top: '50',
      containLabel: true
    },
    xAxis: {
      type: 'category',
      data: chartDaysData,
      axisLabel: {
        color: topic.value.axisColor,
      },
      axisTick: {
        show: false,
      },
      axisLine: {
        show: true,
        lineStyle: {
          color: topic.value.axisColor,
          width: 1,
        }
      },
    },
    yAxis: {
      axisLabel: {
        color: topic.value.axisColor,
      },
      max: (params) => {
        if (params.max < 8) {
          return 10
        }
      },
      splitLine: {
        show: true,
        lineStyle: {
          color: topic.value.splitLineColor,  // ← 横线颜色
          type: 'solid',    // dashed=虚线，solid=实线
          width: 1
        }
      },
      axisLine: {
        show: true,
        lineStyle: {
          color: topic.value.axisColor,
          width: 0,
        }
      },
      type: 'value',
      boundaryGap: [0, 0.1],
    },
    series: [
      {
        name: t('emailReceived'),
        type: 'bar',
        stack: 'total', // 堆叠组标识（必须相同）
        barWidth: '60%',
        barMaxWidth: 30,
        emphasis: {
          itemStyle: {
            shadowBlur: 10,
            shadowColor: 'rgba(0,0,0,0.3)',
          }
        },
        data: chartReceiveData,
        itemStyle: {
          color: topic.value.chartBarPrimary,
        }
      },
      {
        name: t('emailSent'),
        type: 'bar',
        stack: 'total', // 堆叠组标识（必须相同）
        emphasis: {
          itemStyle: {
            shadowBlur: 10,
            shadowColor: 'rgba(0,0,0,0.3)'
          }
        },
        data: chartSendData,
        itemStyle: {
          color: topic.value.chartBarSecondary,
        }
      }
    ]
  };

  emailColumn.setOption(option);
}

function createSendGauge() {
  if (sendGauge) {
    sendGauge.dispose()
  }
  sendGauge = echarts.init(document.querySelector(".send-count"));
  let option = {
    tooltip: {
      textStyle: {
        color: topic.value.color
      },
      backgroundColor: topic.value.background
    },
    series: [{
      name: t('sentToday'),
      type: 'gauge',
      max: daySendTotal >= 1000 ? 10000 : daySendTotal >= 100 ? 1000 : 100,
      // 进度条颜色（新增）
      progress: {
        show: true,
        roundCap: true,
        itemStyle: {
          color: topic.value.chartPrimary
        }
      },
      // 指针颜色（新增）
      pointer: {
        itemStyle: {
          color: topic.value.chartPrimary
        }
      },
      axisLabel: {
        color: topic.value.gaugeSplitLine,
      },
      // 轴线背景色（新增）
      axisLine: {
        roundCap: true,
        lineStyle: {
          color: [[1, topic.value.containerBackground]]
        }
      },
      splitLine: {
        lineStyle: {
          color: topic.value.gaugeSplitLine, // 大刻度线颜色
        }
      },
      // 刻度颜色（新增）
      axisTick: {
        lineStyle: {
          color: topic.value.axisColor
        }
      },
      // 中心文字颜色（新增）
      detail: {
        valueAnimation: true,
        formatter: '{value}',
        color: topic.value.color // 黑色文字
      },
      data: [{
        value: daySendTotal,
        name: t('total'),
        // 名称标签颜色（新增）
        title: {
          color: topic.value.color  // 灰色标签
        }
      }]
    }],
    color: [topic.value.chartPrimary]
  };
  sendGauge.setOption(option);
}


</script>
<style>
.percentage-value {
  display: block;
  margin-top: 10px;
  font-size: 28px;
}

.percentage-label {
  display: block;
  margin-top: 10px;
  font-size: 12px;
}
</style>
<style scoped lang="scss">
.analysis-loading,
.analysis-scroll {
  height: 100%;
  background: var(--settings-page-background);
}

.analysis-loading {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.analysis {
  min-height: 100%;
  padding: 28px clamp(16px, 2.4vw, 32px) 36px;
  gap: 24px;
  background: var(--settings-page-background);
  display: grid;
  grid-auto-rows: min-content;

  .dashboard-heading {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;

    h1 {
      margin: 0;
      font-size: 24px;
      line-height: 1.2;
      font-weight: 650;
      letter-spacing: -.04em;
      color: var(--el-text-color-primary);
    }

    p {
      margin: 7px 0 0;
      color: var(--el-text-color-secondary);
      font-size: 13px;
    }

    .dashboard-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .period-select {
      width: 150px;
    }

    @media (max-width: 600px) {
      align-items: flex-start;
      flex-direction: column;

      .dashboard-actions,
      .period-select {
        width: 100%;
      }
    }
  }

  .title {
    display: flex;
    align-items: center;
    min-height: 54px;
    margin: 0;
    padding: 16px 20px 4px;
    color: var(--el-text-color-primary);
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -.01em;
  }

  .number {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 16px;
    @media (max-width: 1100px) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    @media (max-width: 820px) {
      grid-template-columns: 1fr;
      gap: 12px;
    }

    .number-item {
      background: var(--el-bg-color);
      border-radius: 10px;
      border: 1px solid var(--el-border-color);
      padding: 20px;
      box-shadow: 0 1px 2px rgb(0 0 0 / 4%);
      cursor: pointer;
      transition: border-color 150ms ease, box-shadow 150ms ease, transform 150ms ease;

      &:hover {
        border-color: var(--el-text-color-secondary);
        box-shadow: 0 4px 12px rgb(0 0 0 / 7%);
        transform: translateY(-1px);
      }

      &:focus-visible {
        outline: 2px solid var(--el-text-color-secondary);
        outline-offset: 2px;
      }

      .top {
        display: grid;
        justify-content: space-between;
        align-content: center;
        grid-template-columns: auto auto;

        .left {
          display: grid;
          gap: 5px;
          grid-auto-rows: min-content;

          > div:first-child {
            color: var(--el-text-color-secondary);
            font-size: 13px;
            font-weight: 500;
          }

          > div:last-child {
            font-size: 13px;
          }

          :deep(.el-statistic__number) {
            color: var(--el-text-color-primary);
            font-size: 30px;
            font-weight: 650;
            letter-spacing: -.04em;
          }
        }

        .right {
          display: grid;
          align-items: center;

          .count-icon {
            top: 3px;
            position: relative;
            display: grid;
            align-items: center;
            padding: 10px;
            border-radius: 8px;
            background: var(--light-ill);
            color: var(--el-text-color-secondary);
          }
        }

      }

      .delete-ratio {
        width: 100%;
        display: grid;
        grid-template-columns:  auto auto;
        justify-content: start;
        gap: 16px;
        padding-top: 14px;
        color: var(--el-text-color-secondary);
        font-size: 12px;

        .normal {
          width: fit-content;
          color: var(--el-color-success);
          font-weight: 600;
          margin-left: 3px;
        }

        .deleted {
          width: fit-content;
          color: var(--el-color-danger);
          font-weight: 600;
          margin-left: 3px;
        }
      }

    }
  }

  .picture {
    display: grid;
    grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr);
    gap: 16px;
    @media (max-width: 1024px) {
      grid-template-columns: 1fr;
      gap: 12px;
    }

    .picture-item {
      min-width: 0;
      background: var(--el-bg-color);
      border-radius: 10px;
      border: 1px solid var(--el-border-color);
      box-shadow: 0 1px 2px rgb(0 0 0 / 4%);
      overflow: hidden;

      .source-button {
        padding-right: 15px;
        display: flex;
        align-items: start;

        :deep(.el-radio-button__inner) {
          padding: 6px 10px;
        }
      }

      .sender-pie {
        height: 330px;
        @media (max-width: 767px) {
          height: 200px;
        }
      }

      .increase-line {
        height: 330px;
        @media (max-width: 767px) {
          height: 280px;
        }
      }
    }
  }

  .picture-cs {
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(320px, .75fr);
    gap: 16px;
    @media (max-width: 1024px) {
      grid-template-columns: 1fr;
      gap: 12px;
    }

    .picture-cs-item {
      min-width: 0;
      background: var(--el-bg-color);
      border-radius: 10px;
      border: 1px solid var(--el-border-color);
      box-shadow: 0 1px 2px rgb(0 0 0 / 4%);
      overflow: hidden;

      .send-count {
        height: 330px;
        @media (max-width: 767px) {
          height: 320px;
        }
      }

      .email-column {
        height: 330px;
        @media (max-width: 767px) {
          height: 250px;
        }
      }
    }
  }
}

</style>




















