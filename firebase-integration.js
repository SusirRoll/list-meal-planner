import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut, sendPasswordResetEmail
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, collection, addDoc, getDocs,
  query, where, limit, updateDoc, deleteDoc, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

const CONFIG_KEY = 'list_firebase_web_config_v1';
const SDK_VERSION = '13.5.1';
const dirtyKey = uid => `list_firebase_unsynced_v1_${uid}`;
function hasUnsyncedLocalState(uid) { try { return localStorage.getItem(dirtyKey(uid)) === '1'; } catch { return false; } }
function setUnsyncedLocalState(uid, value) { try { if (value) localStorage.setItem(dirtyKey(uid), '1'); else localStorage.removeItem(dirtyKey(uid)); } catch (error) { console.warn('Не удалось сохранить статус синхронизации', error); } }
let app = null, auth = null, db = null, user = null, activeUid = null;
let authUnsubscribe = null, pendingRegistrationState = null, localDirty = false;
let ownCollections = [], publicCollections = [], collectionCache = new Map();
let panelObserver = null, sdkReady = false;
const $ = (selector, root=document) => root.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

function toast(message) {
  const el = $('#toast');
  if (el) { el.textContent = message; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 3200); }
  else console.info(message);
}
function configText() { try { return localStorage.getItem(CONFIG_KEY) || ''; } catch { return ''; } }
function currentBridge() { return window.ListAppBridge || null; }
function stateRef(uid=activeUid) { return doc(db, 'users', uid, 'appData', 'main'); }
function recipeCollectionRef() { return collection(db, 'recipeCollections'); }
function setStatus(message, bad=false) {
  const el = $('#fb-status');
  if (el) { el.textContent = message; el.dataset.error = bad ? 'true' : 'false'; }
}
function friendlyError(error) {
  const code = error?.code || '';
  const map = {
    'auth/email-already-in-use':'Этот адрес уже зарегистрирован.',
    'auth/invalid-email':'Проверьте адрес электронной почты.',
    'auth/weak-password':'Пароль должен содержать не менее 6 символов.',
    'auth/invalid-credential':'Неверная почта или пароль.',
    'auth/user-not-found':'Аккаунт с таким адресом не найден.',
    'auth/wrong-password':'Неверный пароль.',
    'auth/too-many-requests':'Слишком много попыток. Попробуйте позже.',
    'permission-denied':'Firestore запретил операцию. Проверьте правила безопасности.',
    'unavailable':'Firebase временно недоступен. Проверьте интернет.'
  };
  return map[code] || error?.message || 'Неизвестная ошибка Firebase.';
}
function parseConfig(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('Вставьте корректный JSON-объект firebaseConfig.'); }
  if (!value || typeof value !== 'object' || !value.apiKey || !value.authDomain || !value.projectId || !value.appId) {
    throw new Error('В конфигурации нужны apiKey, authDomain, projectId и appId.');
  }
  return value;
}
async function initializeFirebase(config) {
  if (app) {
    if (app.options.projectId === config.projectId && app.options.apiKey === config.apiKey) return;
    if (authUnsubscribe) authUnsubscribe();
    authUnsubscribe = null;
    user = null; activeUid = null;
    await deleteApp(app);
    app = auth = db = null;
  }
  app = initializeApp(config, 'list-meal-planner');
  auth = getAuth(app);
  db = getFirestore(app);
  if (!authUnsubscribe) authUnsubscribe = onAuthStateChanged(auth, handleAuthChange);
  sdkReady = true;
  updatePanel();
}

function basePanelHtml() {
  const defaultConfig = '{\n  "apiKey": "...",\n  "authDomain": "ВАШ-ПРОЕКТ.firebaseapp.com",\n  "projectId": "ВАШ-ПРОЕКТ",\n  "appId": "..."\n}';
  return `
    <section class="panel settings-section list-firebase-panel" id="list-firebase-panel">
      <h2>Аккаунт и облачные подборки</h2>
      <p>У каждого аккаунта свои настройки, меню и рецепты. Облачная синхронизация запускается вручную.</p>
      <div class="list-fb-config" id="fb-config-area">
        <label class="field"><span>Конфигурация веб-приложения Firebase</span><textarea id="fb-config-input" rows="5" spellcheck="false" placeholder='${esc(defaultConfig)}'></textarea></label>
        <div class="list-fb-actions"><button class="button button-primary" type="button" data-fb-action="connect">Подключить Firebase</button><button class="button button-quiet button-small" type="button" data-fb-action="forget-config">Очистить конфигурацию</button></div>
        <small>Конфигурация берётся в Firebase Console → Project settings → Your apps → SDK setup. Это публичные параметры веб-приложения, а не пароль.</small>
      </div>
      <div class="list-fb-auth" id="fb-auth-area" hidden>
        <div class="list-fb-status-line"><span id="fb-status" role="status">Firebase подключён.</span><span class="list-fb-version">SDK ${SDK_VERSION}</span></div>
        <div id="fb-signed-out">
          <div class="list-fb-form-grid">
            <label class="field"><span>Электронная почта</span><input id="fb-email" type="email" autocomplete="email" placeholder="name@example.com"></label>
            <label class="field"><span>Пароль</span><input id="fb-password" type="password" autocomplete="current-password" placeholder="Не менее 6 символов"></label>
          </div>
          <div class="list-fb-actions"><button class="button button-primary" type="button" data-fb-action="login">Войти</button><button class="button button-secondary" type="button" data-fb-action="register">Создать аккаунт</button><button class="button button-quiet button-small" type="button" data-fb-action="reset-password">Сбросить пароль</button></div>
        </div>
        <div id="fb-signed-in" hidden>
          <div class="list-fb-user"><div class="list-fb-avatar">Л</div><div><strong id="fb-user-email"></strong><small id="fb-user-uid"></small></div><button class="button button-quiet button-small" type="button" data-fb-action="logout">Выйти</button></div>
          <div class="list-fb-sync"><div><strong>Данные этого аккаунта</strong><small id="fb-sync-copy">Изменения хранятся локально до ручной синхронизации.</small></div><button class="button button-primary" type="button" data-fb-action="sync">Синхронизировать</button></div>
        </div>
      </div>
      <div class="list-fb-collections" id="fb-collections-area" hidden>
        <div class="list-fb-divider"></div>
        <h3>Мои сборки рецептов</h3>
        <p>Выбери рецепты из своей библиотеки, собери подборку и оставь её приватной или опубликуй для всех.</p>
        <div class="list-fb-form-grid">
          <label class="field"><span>Название сборки</span><input id="fb-collection-title" maxlength="100" placeholder="Например, Быстрые ужины"></label>
          <label class="field"><span>Описание</span><input id="fb-collection-description" maxlength="500" placeholder="Что входит в подборку"></label>
        </div>
        <label class="field list-fb-recipe-picker"><span>Рецепты в сборке (можно выбрать несколько)</span><select id="fb-recipe-select" multiple size="7"></select></label>
        <label class="list-fb-checkbox"><input type="checkbox" id="fb-publish-now"> Опубликовать сборку в общей библиотеке сразу</label>
        <div class="list-fb-actions"><button class="button button-primary" type="button" data-fb-action="create-collection">Создать сборку</button><button class="button button-quiet button-small" type="button" data-fb-action="refresh-collections">Обновить библиотеку</button></div>
        <div class="list-fb-collection-columns">
          <div><h4>Мои сборки</h4><div id="fb-own-collections" class="list-fb-list"><p class="list-fb-empty">Пока нет сборок.</p></div></div>
          <div><h4>Общая библиотека</h4><div id="fb-public-collections" class="list-fb-list"><p class="list-fb-empty">Загружаем подборки…</p></div></div>
        </div>
      </div>
      <div class="list-fb-footnote">Настройки каждого аккаунта изолированы. Для переноса изменений на другое устройство нажми «Синхронизировать». Публичные подборки нельзя редактировать чужим авторам.</div>
    </section>`;
}
function injectPanel() {
  const content = $('#app-content');
  const form = content?.querySelector('#settings-form');
  if (!form || content.querySelector('#list-firebase-panel')) return;
  form.insertAdjacentHTML('afterend', basePanelHtml());
  const configInput = $('#fb-config-input');
  if (configInput) configInput.value = configText();
  populateRecipeOptions();
  updatePanel();
  if (!sdkReady && configText()) {
    try { initializeFirebase(parseConfig(configText())).catch(err => setStatus(friendlyError(err), true)); }
    catch (error) { setStatus(error.message, true); }
  }
}
function populateRecipeOptions() {
  const select = $('#fb-recipe-select');
  const bridge = currentBridge();
  if (!select || !bridge) return;
  const recipes = bridge.getRecipes();
  const selected = new Set(Array.from(select.selectedOptions || []).map(o => o.value));
  // Start with no recipes selected: a collection should contain only the items the author chose.
  select.innerHTML = recipes.map(r => `<option value="${Number(r.id)}" ${selected.has(String(r.id)) ? 'selected' : ''}>${esc(r.name)} · ${esc(r.meal_type)}</option>`).join('');
}
function updatePanel() {
  const panel = $('#list-firebase-panel');
  if (!panel) return;
  const configArea = $('#fb-config-area', panel);
  const authArea = $('#fb-auth-area', panel);
  const signedOut = $('#fb-signed-out', panel);
  const signedIn = $('#fb-signed-in', panel);
  const collections = $('#fb-collections-area', panel);
  if (authArea) authArea.hidden = !sdkReady;
  if (configArea) configArea.hidden = false;
  if (signedOut) signedOut.hidden = !!user;
  if (signedIn) signedIn.hidden = !user;
  if (collections) collections.hidden = !sdkReady;
  if (user) {
    const email = $('#fb-user-email', panel); if (email) email.textContent = user.email || 'Аккаунт Firebase';
    const uid = $('#fb-user-uid', panel); if (uid) uid.textContent = `Профиль: ${user.uid.slice(0,8)}…`;
  }
  const syncCopy = $('#fb-sync-copy', panel);
  if (syncCopy && user) syncCopy.textContent = localDirty ? 'Есть локальные изменения, которые ещё не отправлены в облако.' : 'Облачная копия синхронизирована или ещё не изменялась.';
  if (sdkReady && !user) setStatus('Firebase подключён. Войди или создай аккаунт.');
  if (user && db) loadCollections().catch(err => setStatus(friendlyError(err), true));
}
async function handleAuthChange(nextUser) {
  if (!nextUser) {
    const previousUid = activeUid;
    user = null;
    activeUid = null;
    if (previousUid && currentBridge()) currentBridge().switchAccount(null, null);
    localDirty = false;
    updatePanel();
    await loadCollections().catch(() => {});
    setStatus('Вы вышли. Открыт локальный гостевой профиль.');
    return;
  }
  user = nextUser;
  if (activeUid !== nextUser.uid) {
    setStatus('Загружаем данные аккаунта…');
    try {
      const ref = stateRef(nextUser.uid);
      const snap = await getDoc(ref);
      const hasDraft = hasUnsyncedLocalState(nextUser.uid);
      // Do not discard offline/local edits that have not yet been sent to Firestore.
      // If such a draft exists, switchAccount loads the UID-specific localStorage copy.
      const restored = snap.exists() && !hasDraft ? snap.data().state : (!snap.exists() ? pendingRegistrationState : null);
      const bridge = currentBridge();
      if (bridge) bridge.switchAccount(nextUser.uid, restored || null);
      activeUid = nextUser.uid;
      if (!snap.exists() && bridge) {
        await setDoc(ref, {state:bridge.getState(), updatedAt:serverTimestamp()});
        setUnsyncedLocalState(nextUser.uid, false);
      } else if (hasDraft) {
        setUnsyncedLocalState(nextUser.uid, true);
        localDirty = true;
      } else {
        setUnsyncedLocalState(nextUser.uid, false);
        localDirty = false;
      }
      pendingRegistrationState = null;
      setStatus(hasDraft ? 'Восстановлены локальные изменения этого аккаунта. Нажми «Синхронизировать», чтобы отправить их в облако.' : 'Вход выполнен. Загружен отдельный профиль этого аккаунта.');
    } catch (error) {
      setStatus(friendlyError(error), true);
    }
  }
  updatePanel();
  await loadCollections().catch(err => setStatus(friendlyError(err), true));
}
async function loadCollections() {
  if (!db) return;
  const [publicSnap, ownSnap] = await Promise.all([
    getDocs(query(recipeCollectionRef(), where('visibility','==','public'), limit(60))),
    user ? getDocs(query(recipeCollectionRef(), where('ownerUid','==',user.uid), limit(60))) : Promise.resolve({docs:[]})
  ]);
  publicCollections = publicSnap.docs.map(d => ({id:d.id,...d.data()}));
  ownCollections = ownSnap.docs.map(d => ({id:d.id,...d.data()}));
  collectionCache = new Map([...publicCollections,...ownCollections].map(x => [x.id,x]));
  renderCollections();
}
function collectionCard(item, own=false) {
  const count = Number(item.recipeCount || item.recipes?.length || 0);
  return `<article class="list-fb-collection-card"><div class="list-fb-collection-head"><strong>${esc(item.title || 'Без названия')}</strong><span class="list-fb-chip">${own ? (item.visibility==='public'?'Опубликована':'Приватная') : 'Публичная'}</span></div><p>${esc(item.description || 'Без описания')}</p><small>${count} рецептов · ${esc(item.ownerName || 'Автор')}</small><div class="list-fb-actions list-fb-card-actions"><button class="button button-secondary button-small" type="button" data-fb-action="download-collection" data-id="${esc(item.id)}">Добавить рецепты</button>${own ? `<button class="button button-quiet button-small" type="button" data-fb-action="toggle-visibility" data-id="${esc(item.id)}">${item.visibility==='public'?'Скрыть':'Опубликовать'}</button><button class="button button-quiet button-small" type="button" data-fb-action="delete-collection" data-id="${esc(item.id)}">Удалить</button>`:''}</div></article>`;
}
function renderCollections() {
  const own = $('#fb-own-collections');
  const pub = $('#fb-public-collections');
  if (own) own.innerHTML = ownCollections.length ? ownCollections.map(c=>collectionCard(c,true)).join('') : '<p class="list-fb-empty">У тебя пока нет собственных сборок.</p>';
  if (pub) pub.innerHTML = publicCollections.length ? publicCollections.map(c=>collectionCard(c,false)).join('') : '<p class="list-fb-empty">Пока нет опубликованных подборок.</p>';
}
async function syncAccountState() {
  if (!user || !db || !currentBridge()) throw new Error('Сначала войди в аккаунт Firebase.');
  const state = currentBridge().getState();
  const serialized = JSON.stringify(state);
  if (new Blob([serialized]).size > 850000) throw new Error('Данных слишком много для одного облачного профиля. Удали большие встроенные изображения или сохрани их отдельно.');
  await setDoc(stateRef(user.uid), {state, updatedAt:serverTimestamp()});
  setUnsyncedLocalState(user.uid, false);
  localDirty = false;
  setStatus('Изменения сохранены в облачном профиле.');
  updatePanel();
}
async function registerAccount() {
  const email = ($('#fb-email')?.value || '').trim();
  const password = $('#fb-password')?.value || '';
  if (!email || password.length < 6) throw new Error('Укажи почту и пароль длиной не менее 6 символов.');
  pendingRegistrationState = currentBridge()?.getState() || null;
  await createUserWithEmailAndPassword(auth, email, password);
  setStatus('Аккаунт создан. Загружаем его профиль…');
}
async function loginAccount() {
  const email = ($('#fb-email')?.value || '').trim();
  const password = $('#fb-password')?.value || '';
  if (!email || !password) throw new Error('Укажи почту и пароль.');
  await signInWithEmailAndPassword(auth, email, password);
}
async function createCollection() {
  if (!user || !db || !currentBridge()) throw new Error('Войди в аккаунт, чтобы создавать сборки.');
  const title = ($('#fb-collection-title')?.value || '').trim();
  const description = ($('#fb-collection-description')?.value || '').trim();
  const select = $('#fb-recipe-select');
  const ids = Array.from(select?.selectedOptions || []).map(o=>Number(o.value));
  if (!title) throw new Error('Напиши название сборки.');
  if (!ids.length) throw new Error('Выбери хотя бы один рецепт.');
  const payload = currentBridge().exportRecipesByIds(ids);
  const recipes = payload.recipes || [];
  if (!recipes.length) throw new Error('Не удалось собрать выбранные рецепты.');
  if (recipes.length > 80) throw new Error('В одной сборке можно разместить не более 80 рецептов.');
  if (new Blob([JSON.stringify(recipes)]).size > 760000) throw new Error('Сборка слишком большая для одного документа. Удали крупные встроенные изображения.');
  const published = !!$('#fb-publish-now')?.checked;
  await addDoc(recipeCollectionRef(), {
    ownerUid:user.uid,
    ownerName:(user.displayName || user.email?.split('@')[0] || 'Автор').slice(0,60),
    title:title.slice(0,100), description:description.slice(0,500),
    visibility:published ? 'public' : 'private',
    recipeCount:recipes.length, recipes,
    createdAt:serverTimestamp(), updatedAt:serverTimestamp()
  });
  $('#fb-collection-title').value = '';
  $('#fb-collection-description').value = '';
  $('#fb-publish-now').checked = false;
  await loadCollections();
  toast(published ? 'Сборка опубликована в общей библиотеке.' : 'Приватная сборка сохранена в аккаунте.');
}
async function handleAction(button) {
  const action = button.dataset.fbAction;
  const id = button.dataset.id;
  if (action === 'connect') {
    const raw = $('#fb-config-input')?.value || '';
    const config = parseConfig(raw);
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    await initializeFirebase(config);
    setStatus('Firebase подключён. Теперь можно войти или зарегистрироваться.');
    toast('Firebase подключён');
  } else if (action === 'forget-config') {
    if (user) await signOut(auth);
    localStorage.removeItem(CONFIG_KEY);
    if (authUnsubscribe) authUnsubscribe();
    if (app) await deleteApp(app);
    app = auth = db = null; user = null; activeUid = null; sdkReady = false; authUnsubscribe = null;
    updatePanel();
    setStatus('Конфигурация очищена. Локальный режим продолжает работать.');
  } else if (action === 'register') await registerAccount();
  else if (action === 'login') await loginAccount();
  else if (action === 'logout') await signOut(auth);
  else if (action === 'reset-password') {
    const email = ($('#fb-email')?.value || '').trim();
    if (!email) throw new Error('Сначала укажи адрес электронной почты.');
    await sendPasswordResetEmail(auth, email);
    toast('Письмо для сброса пароля отправлено.');
  } else if (action === 'sync') await syncAccountState();
  else if (action === 'create-collection') await createCollection();
  else if (action === 'refresh-collections') await loadCollections();
  else if (action === 'download-collection') {
    const item = collectionCache.get(id);
    if (!item) throw new Error('Подборка не найдена. Обнови библиотеку.');
    const result = currentBridge().importRecipes({format:'list-recipes',version:1,recipes:item.recipes || []}, 'merge');
    const importedCount = Number(result?.added || 0) + Number(result?.updated || 0);
    toast(`Добавлено или обновлено рецептов: ${importedCount}`);
    populateRecipeOptions();
  } else if (action === 'toggle-visibility') {
    const item = ownCollections.find(x=>x.id===id);
    if (!item || item.ownerUid !== user?.uid) throw new Error('Изменять можно только свои сборки.');
    await updateDoc(doc(db,'recipeCollections',id), {visibility:item.visibility==='public'?'private':'public',updatedAt:serverTimestamp()});
    await loadCollections();
  } else if (action === 'delete-collection') {
    const item = ownCollections.find(x=>x.id===id);
    if (!item || item.ownerUid !== user?.uid) throw new Error('Удалять можно только свои сборки.');
    if (!confirm('Удалить эту сборку?')) return;
    await deleteDoc(doc(db,'recipeCollections',id));
    await loadCollections();
  }
  updatePanel();
}

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-fb-action]');
  if (!button) return;
  event.preventDefault();
  button.disabled = true;
  try { await handleAction(button); }
  catch (error) { setStatus(friendlyError(error), true); toast(friendlyError(error)); }
  finally { if (button.isConnected) button.disabled = false; }
});
window.addEventListener('list:local-change', event => {
  const writtenKey = event.detail?.storageKey;
  // Account switching writes the previous profile first; only mark the currently
  // signed-in user's own storage namespace as dirty.
  if (user && writtenKey === `list_meal_planner_data_v1_user_${user.uid}`) {
    setUnsyncedLocalState(user.uid, true);
    localDirty = true;
    const copy=$('#fb-sync-copy');
    if(copy) copy.textContent='Есть локальные изменения, которые ещё не отправлены в облако.';
  }
});
window.addEventListener('list:account-change', () => { localDirty = false; updatePanel(); });

function observeSettingsPage() {
  injectPanel();
  if (panelObserver) return;
  const target = $('#app-content');
  if (!target) return;
  panelObserver = new MutationObserver(() => injectPanel());
  panelObserver.observe(target, {childList:true, subtree:true});
}
observeSettingsPage();
window.addEventListener('load', observeSettingsPage);
setInterval(observeSettingsPage, 1200);

// Restore Firebase config from this browser. If the device is offline, the local app still works.
const savedConfig = configText();
if (savedConfig) {
  try { await initializeFirebase(parseConfig(savedConfig)); }
  catch (error) { console.warn('Firebase не подключён:', error); setStatus(friendlyError(error), true); }
}
