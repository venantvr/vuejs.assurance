import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import './styles/base.css'
import './composables/useInstall.js'
import { openIdbBackend } from './lib/idb.js'
import { initStorage } from './lib/storage.js'

// La base est chargée depuis IndexedDB avant d'afficher l'application : le reste
// du code lit ensuite une copie mémoire synchrone (voir lib/storage.js).
// Sans IndexedDB, l'application s'ouvre quand même et signale qu'elle ne peut pas enregistrer.
openIdbBackend()
  .catch((error) => {
    console.error('IndexedDB indisponible :', error)
    return null
  })
  .then((backend) => initStorage({ backend }))
  .catch((error) => console.error('Chargement du stockage impossible :', error))
  .then(() => createApp(App).use(createPinia()).mount('#app'))

// Hors ligne : service worker, en production et en https (ou localhost) uniquement.
if (import.meta.env.PROD && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* l'application fonctionne sans */ })
  })
}
