import { createApp } from 'vue'

import { createI18n, I18N_KEY } from '../i18n.js'
import { applyTheme, readTheme } from '../theme.js'
import AdminApp from './AdminApp.vue'
import './admin.less'

applyTheme(readTheme())
createApp(AdminApp).provide(I18N_KEY, createI18n()).mount('#app')
