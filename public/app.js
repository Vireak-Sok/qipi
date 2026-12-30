import { TRAVEL_OPTIONS } from "./js/shared.js";
import { QipiAuth, normalizePhoneNumber } from "./auth.js";
import { copy } from "./i18n.js";

import { $, icon, esc, profileUsernameForId, saveLocal, dateToday } from "./js/core.js";
import { createRouter } from "./js/routing.js";
import { createSelectControls } from "./js/selects.js";
import { createLoadingViews } from "./js/loading.js";
import { createApiClient } from "./js/api.js";
import { createMediaClient, revealImage } from "./js/media.js";
import { createSearchController } from "./js/search.js";
import { createProfileController } from "./js/profile.js";
import { createFeedController } from "./js/feed.js";
import { createTripCard } from "./js/trip-card.js";
import { createAppState } from "./js/state.js";
import { createSafetyController } from "./js/safety.js";
import { createPwaController } from "./js/pwa.js";
import { createCampaignController } from "./js/campaigns.js";
import { isValidUsername, normalizeUsername } from "./js/route-config.js";

// Application state and shared helpers.
const auth = new QipiAuth();
const state = createAppState();
state.guestSavedTrips = [...state.savedTrips];
const t = (key) => copy[state.lang][key] || copy.en[key] || key;
const label = (value) => value?.[state.lang] || value?.en || "";
const displayName = () => auth.user?.user_metadata?.display_name?.trim() || auth.user?.email?.split("@")[0] || "";
let toastTimeout;
let chatNotificationRequest = null;
let chatNotificationRequestUserId = "";
let chatNotificationViewerId = "";
let chatNotificationBaselineReady = false;
let activityNotificationBaselineReady = false;
let incomingNotificationTimeout;
let historyRestoring = false;
let explicitNavigation = false;
let historyPreserving = false;
let locationRestoreRequestId = 0;
let pendingBackAction = null;
let pendingBackResolve = null;

// Controllers share the same state; render callbacks run only after initialization.
const { usernameFromPath, profileIdFromLocation, pageUrl, viewFromLocation, setLink, pushPage, replacePage, markCurrent, canGoBack } = createRouter(state);
const { enhanceSelects, syncEnhancedSelect, syncEnhancedSelects, closeEnhancedSelect } = createSelectControls();
const { showDialogLoading, renderDialogError, renderSettingsAccountLoading, skeletonPostsMarkup, renderTripListLoading, renderRoutesLoading, renderLoadingError } = createLoadingViews({ t, showDialog });
const { api, event } = createApiClient({ auth, state, t });
const safety = createSafetyController({ api, auth, setPageView, toast, openAuth });
const pwa = createPwaController({ t, toast });
const { openCampaignsPage, renderLoading: renderCampaignsLoading } = createCampaignController({ api, auth, setPageView, toast, openAuth });
const { appMediaUrl, storagePublicUrl, avatarContents, uploadImage } = createMediaClient({ auth, t });
const tripCardMarkup = createTripCard({ state, t, label, dateParts, dateLabel, routeFor, avatarContents, appMediaUrl });
const { renderRoutes, renderFilter, syncSearchFilterControls, renderTrips, loadTrips, openFeedPage, openExplorePage, openTripsPage, renderFeedLoading, loadFeedData } = createFeedController({
  state, t, label, routeFor, syncEnhancedSelect, api, setPageView, renderRoutesLoading, renderTripListLoading, renderLoadingError, toast, applyLanguage, safety,
  tripCardMarkup: (trip) => tripCardMarkup(trip)
});
const { setSearch, submitSearch, loadSearchResults, renderSearchResultsLoading, renderSearchRecents, closeDesktopSearch, clearFeedDraft, bindSearchEvents } = createSearchController({
  state, t, api, renderTrips, syncSearchFilterControls, setPageView, renderTripListLoading, renderLoadingError, toast
});
const { openProfile, renderProfileLoading, renderProfile, renderProfileCard, renderProfileTabPanel, selectProfileTab } = createProfileController({
  state, auth, t, label, displayName, usernameFromPath, setLink, setPageView, api, renderFilter, renderRoutes, refreshMe, renderLoadingError, toast,
  dateParts, dateLabel, routeFor, avatarContents, appMediaUrl, skeletonPostsMarkup, tripCardMarkup, loadSavedTrips
});

const ENTRY_CHOICE_KEY = "qipi:entry-choice";
function entryChoice() {
  try {
    const saved = localStorage.getItem(ENTRY_CHOICE_KEY);
    if (saved) return saved;
    const previousSessionChoice = sessionStorage.getItem(ENTRY_CHOICE_KEY);
    if (previousSessionChoice) localStorage.setItem(ENTRY_CHOICE_KEY, previousSessionChoice);
    return previousSessionChoice;
  } catch {
    try { return sessionStorage.getItem(ENTRY_CHOICE_KEY); } catch { return "guest"; }
  }
}
function saveEntryChoice(value) {
  try { localStorage.setItem(ENTRY_CHOICE_KEY, value); } catch {}
  try { sessionStorage.setItem(ENTRY_CHOICE_KEY, value); } catch {}
}
let entryReturnView = "feed";
async function restoreEntryReturnView() {
  if (entryReturnView === "saved") await openSavedTrips();
  else if (entryReturnView === "explore") await openExplorePage();
  else if (entryReturnView === "campaigns") await openCampaignsPage();
  else if (entryReturnView === "search-results") {
    setPageView("search-results");
    renderSearchResultsLoading();
    await loadFeedData();
    await loadSearchResults({ loadPosts: false });
  }
  else if (entryReturnView === "profile") {
    const profileId = profileIdFromLocation() || auth.user?.id;
    if (profileId) await openProfile(profileId);
    else {
      entryReturnView = "feed";
      await openFeedPage();
    }
  }
  else setPageView(entryReturnView);
}
function routeFor(id) { return state.routes.find((route) => route.id === id); }
function dateLabel(date) {
  const locale = state.lang === "km" ? "km-KH" : state.lang === "zh" ? "zh-CN" : "en-GB";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}
function dateParts(date) {
  const parsed = new Date(`${date}T00:00:00Z`);
  const locale = state.lang === "km" ? "km-KH" : state.lang === "zh" ? "zh-CN" : "en-GB";
  return {
    day: new Intl.DateTimeFormat(locale, { day: "2-digit", timeZone: "UTC" }).format(parsed),
    month: new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(parsed)
  };
}
function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => element.classList.remove("show"), 3500);
}
function setError(form, message) {
  const box = form.querySelector(".error-message");
  if (box) { box.textContent = message; box.classList.add("show"); }
}
function closeDialogs() {
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
}
function isLocationBackedDialog(dialog) {
  if (!dialog || !["route-dialog", "trip-dialog"].includes(dialog.id)) return false;
  return dialog.id === "route-dialog"
    ? Boolean(new URLSearchParams(location.search).get("route"))
    : /^\/post\/[^/]+\/?$/.test(location.pathname) || Boolean(new URLSearchParams(location.search).get("trip"));
}
function closeAppDialog(dialog) {
  if (isLocationBackedDialog(dialog) && canGoBack()) {
    history.back();
    return;
  }
  dialog?.close();
  if (isLocationBackedDialog(dialog)) setLink();
}
function showDialog(id, html) {
  closeDialogs();
  const dialog = document.getElementById(id);
  dialog.querySelector("[id$='-content']").innerHTML = html;
  enhanceSelects(dialog);
  dialog.showModal();
}
function applyLanguage() {
  document.documentElement.lang = state.lang === "zh" ? "zh-Hans" : state.lang;
  document.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = t(node.dataset.i18n); });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => { node.placeholder = t(node.dataset.i18nPlaceholder); });
  document.querySelectorAll("[data-i18n-aria-label]").forEach((node) => { node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel)); });
  if ($("#settings-language")) $("#settings-language").value = state.lang;
  renderAccount(); renderRoutes(); renderFilter(); renderTrips();
  renderProfileSuggestions();
  if (state.view === "profile") renderProfile();
  if (state.view === "settings") renderSettings();
  if (state.view === "account-settings") renderAccountSettings();
  renderChatNotifications();
  syncEnhancedSelects();
}

function renderAccount() {
  const name = displayName();
  const signedIn = Boolean(auth.user);
  $("#account-label").textContent = name || t("signIn");
  $("#account-label").hidden = signedIn;
  $("#account-button").classList.toggle("is-profile-only", signedIn);
  const avatarPath = auth.user?.user_metadata?.avatar_path || "";
  $("#account-avatar").innerHTML = name ? avatarContents(name, avatarPath) : icon("user");
  $("#rail-avatar").innerHTML = avatarContents(name || "Q", avatarPath);
  $("#composer-avatar").innerHTML = avatarContents(name || "Q", avatarPath);
  $("#rail-user-name").textContent = name || t("guestTraveler");
  const profileLabel = name ? `${t("profile")}: ${name}` : t("signIn");
  $("#account-button").setAttribute("aria-label", profileLabel);
  $(".rail-profile")?.setAttribute("aria-label", profileLabel);
}

function renderChatNotifications() {
  const unread = auth.user ? state.conversations.filter((item) => Number(item.unreadCount) > 0) : [];
  const messageTotal = unread.reduce((count, item) => count + Number(item.unreadCount), 0);
  const activityUnread = auth.user ? Number(state.notificationUnreadCount ?? state.notifications.filter((item) => !item.readAt).length) : 0;
  const total = messageTotal + activityUnread;
  const messageLabel = messageTotal > 99 ? "99+" : String(messageTotal);
  const notificationLabel = total > 99 ? "99+" : String(total);
  document.querySelectorAll("[data-message-badge]").forEach((badge) => {
    badge.hidden = messageTotal === 0;
    badge.textContent = messageTotal ? messageLabel : "";
  });
  document.querySelectorAll("[data-notification-badge]").forEach((badge) => {
    badge.hidden = total === 0;
    badge.textContent = total ? notificationLabel : "";
  });
  document.querySelectorAll('[data-page-view="messages"]').forEach((link) => {
    if (messageTotal) link.setAttribute("aria-label", `${t("messages")} (${messageLabel})`);
    else link.removeAttribute("aria-label");
  });
  const button = $("[data-action='open-notifications']");
  if (button) button.setAttribute("aria-label", total ? `${t("notifications")} (${notificationLabel})` : t("notifications"));
  const list = $("#notification-page-list");
  const empty = $("#notification-page-empty");
  const markAll = $("#notifications-mark-all");
  const enableAlerts = $("#notifications-view [data-action='enable-browser-notifications']");
  if (enableAlerts) enableAlerts.hidden = !auth.user || typeof Notification === "undefined" || Notification.permission !== "default";
  if (!list || !empty) return;
  const activityItems = auth.user ? state.notifications.map((item) => {
    const actor = item.actor || { displayName: t("traveler"), username: "", avatarPath: "" };
    const labelKey = notificationLabelKey(item.type);
    const time = item.createdAt ? new Intl.DateTimeFormat(state.lang, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(item.createdAt)) : "";
    return {
      createdAt: item.createdAt,
      markup: `<button class="notification-message activity-notification ${item.readAt ? "is-read" : ""}" type="button" data-action="open-activity-notification" data-id="${esc(item.id)}" data-type="${esc(item.type)}" data-target="${esc(item.type === "follow" ? actor.id : item.targetId)}">${messageAvatar(actor)}<span class="notification-message-copy"><strong>${esc(actor.displayName || actor.username || t("traveler"))}</strong><small>${esc(t(labelKey))}${item.targetLabel ? ` · <em>${esc(item.targetLabel)}</em>` : ""}</small><time>${esc(time)}</time></span>${item.readAt ? "" : `<b class="notification-unread-dot" aria-label="${esc(t("unread"))}"></b>`}</button>`
    };
  }) : [];
  const messageItems = unread.map((item) => {
    const createdAt = item.lastMessage?.created_at || item.updatedAt || "";
    const time = createdAt ? new Intl.DateTimeFormat(state.lang, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(createdAt)) : "";
    return {
      createdAt,
      markup: `<button class="notification-message" type="button" data-action="open-notification-conversation" data-id="${esc(item.id)}">${messageAvatar(item.profile)}<span class="notification-message-copy"><strong>${esc(item.profile.displayName || item.profile.username || t("traveler"))}</strong><small>${esc(item.lastMessage?.body || t("startConversation"))}</small><time>${esc(time)}</time></span><b class="notification-message-count">${item.unreadCount > 99 ? "99+" : item.unreadCount}</b></button>`
    };
  });
  const items = [...activityItems, ...messageItems].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  list.hidden = items.length === 0;
  empty.hidden = items.length > 0;
  if (markAll) markAll.hidden = total === 0;
  list.innerHTML = items.map((item) => item.markup).join("");
}

function syncActivityNotifications(notifications, unreadCount = notifications.filter((item) => !item.readAt).length) {
  const incoming = activityNotificationBaselineReady
    ? notifications.filter((item) => !item.readAt && !state.notifications.some((previous) => previous.id === item.id))
    : [];
  const changed = JSON.stringify(notifications) !== JSON.stringify(state.notifications);
  state.notifications = notifications;
  state.notificationUnreadCount = Number(unreadCount) || 0;
  if (changed) renderChatNotifications();
  if (incoming.length) {
    const newest = incoming.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
    if (document.hidden) showActivityBrowserNotification(newest);
    else showActivityNotificationAlert(newest);
  }
  activityNotificationBaselineReady = true;
}

function syncConversations(conversations, { updateSidebar = false } = {}) {
  const previous = new Map(state.conversations.map((item) => [item.id, item.lastMessage?.id]));
  const incoming = chatNotificationBaselineReady && auth.user
    ? (conversations || []).filter((item) => item.unreadCount > 0 && item.lastMessage?.sender_id !== auth.user.id && item.lastMessage?.id && (!previous.has(item.id) || previous.get(item.id) !== item.lastMessage.id))
    : [];
  const next = (conversations || []).map((item) => state.view === "messages" && state.conversationProfile && item.id === state.conversationId
    ? { ...item, unreadCount: 0 }
    : item);
  const changed = JSON.stringify(next) !== JSON.stringify(state.conversations);
  state.conversations = next;
  if (changed) renderChatNotifications();
  if (changed && updateSidebar && state.view === "messages") renderMessageSidebarList();
  incoming.forEach(showIncomingMessageNotification);
  return changed;
}

async function refreshChatNotifications() {
  const userId = auth.user?.id;
  if (!userId) return;
  if (chatNotificationRequest && chatNotificationRequestUserId === userId) return chatNotificationRequest;
  const request = (async () => {
    const shouldLoadConversations = !(state.view === "messages" && !state.conversationId && state.messagePoll);
    const [conversationsResult, notificationsResult] = await Promise.allSettled([
      shouldLoadConversations ? api("/api/conversations") : Promise.resolve(null),
      api("/api/notifications")
    ]);
    if (auth.user?.id !== userId) return;
    if (conversationsResult.status === "fulfilled" && conversationsResult.value) {
      syncConversations(conversationsResult.value.conversations, { updateSidebar: true });
      chatNotificationBaselineReady = true;
    }
    if (notificationsResult.status === "fulfilled") {
      syncActivityNotifications(notificationsResult.value.notifications || [], notificationsResult.value.unreadCount);
    }
    // Keep the last known counts visible when the network is unavailable; the
    // next poll retries each endpoint independently.
  })();
  chatNotificationRequest = request;
  chatNotificationRequestUserId = userId;
  try { await request; }
  finally {
    if (chatNotificationRequest === request) {
      chatNotificationRequest = null;
      chatNotificationRequestUserId = "";
    }
  }
}

function startChatNotifications() {
  if (state.chatNotificationPoll) clearInterval(state.chatNotificationPoll);
  state.chatNotificationPoll = null;
  const viewerId = auth.user?.id || "";
  if (viewerId !== chatNotificationViewerId) {
    chatNotificationViewerId = viewerId;
    chatNotificationBaselineReady = false;
    activityNotificationBaselineReady = false;
    state.conversations = [];
    state.notifications = [];
    state.notificationUnreadCount = 0;
    renderChatNotifications();
  }
  if (!auth.user) { state.conversations = []; renderChatNotifications(); return; }
  refreshChatNotifications();
  state.chatNotificationPoll = setInterval(refreshChatNotifications, 12000);
}

function notificationLabelKey(type) {
  return ({ follow: "notificationFollow", like: "notificationLike", comment: "notificationComment", comment_reply: "notificationCommentReply", join_requested: "notificationJoinRequest", join_approved: "notificationJoinApproved", join_declined: "notificationJoinDeclined" })[type] || "notificationNewActivity";
}

function notificationPath(type, targetId, actor = null) {
  if (type === "follow") return `/${encodeURIComponent(actor?.username || actor?.id || targetId)}`;
  if (type === "message") return `/messages/${encodeURIComponent(targetId)}`;
  return `/post/${encodeURIComponent(targetId)}`;
}

async function showBrowserAlert(title, message, tag, url) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const options = { body: message, tag, icon: "/favicon.svg", data: { url } };
  try {
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.ready;
      await registration.showNotification(title, options);
      return;
    }
  } catch { /* Fall back to a page notification when supported. */ }
  try {
    const notification = new Notification(title, options);
    notification.onclick = () => {
      window.focus();
      window.location.assign(url);
      notification.close();
    };
  } catch { /* Browser alerts are optional. */ }
}

function showIncomingMessageNotification(conversation) {
  const sender = conversation.profile?.displayName || conversation.profile?.username || t("traveler");
  const message = String(conversation.lastMessage?.body || t("newMessage")).replace(/\s+/g, " ").trim().slice(0, 160);
  if (document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted") {
    void showBrowserAlert(sender, message, `qipi-message-${conversation.id}`, notificationPath("message", conversation.id));
    return;
  }
  if (document.visibilityState === "visible" && (state.view !== "messages" || state.conversationId !== conversation.id)) {
    showIncomingMessageAlert(conversation, sender, message);
  }
}

function showActivityNotificationAlert(notification) {
  const actor = notification.actor || { displayName: t("traveler"), username: "", avatarPath: "" };
  const summary = t(notificationLabelKey(notification.type));
  const detail = [summary, notification.targetLabel].filter(Boolean).join(" · ");
  const alert = $("#incoming-notification");
  if (!alert) return;
  clearTimeout(incomingNotificationTimeout);
  alert.innerHTML = `<button class="incoming-notification-open" type="button" data-action="open-activity-notification" data-id="${esc(notification.id)}" data-type="${esc(notification.type)}" data-target="${esc(notification.type === "follow" ? actor.id : notification.targetId)}">${messageAvatar(actor)}<span class="incoming-notification-copy"><strong>${esc(t("newActivity"))} · ${esc(actor.displayName || actor.username || t("traveler"))}</strong><small>${esc(detail)}</small><span class="incoming-notification-link">${esc(t("viewActivity"))} ${icon("arrow-right")}</span></span></button><button class="incoming-notification-close" type="button" data-action="dismiss-incoming-notification" aria-label="${esc(t("closeNotification"))}">${icon("close")}</button>`;
  alert.hidden = false;
  incomingNotificationTimeout = setTimeout(() => { alert.hidden = true; }, 7000);
}

function showActivityBrowserNotification(notification) {
  const actor = notification.actor || { displayName: t("traveler"), username: "" };
  const title = actor.displayName || actor.username || t("newActivity");
  const body = [t(notificationLabelKey(notification.type)), notification.targetLabel].filter(Boolean).join(" · ");
  const target = notification.type === "follow" ? actor : null;
  void showBrowserAlert(title, body, `qipi-activity-${notification.id}`, notificationPath(notification.type, notification.targetId, target));
}

function showIncomingMessageAlert(conversation, sender, message) {
  const alert = $("#incoming-notification");
  if (!alert) return;
  clearTimeout(incomingNotificationTimeout);
  alert.innerHTML = `<button class="incoming-notification-open" type="button" data-action="open-incoming-notification" data-id="${esc(conversation.id)}">${messageAvatar(conversation.profile)}<span class="incoming-notification-copy"><strong>${esc(t("newMessageFrom"))} ${esc(sender)}</strong><small>${esc(message || t("newMessage"))}</small><span class="incoming-notification-link">${esc(t("openChat"))} ${icon("arrow-right")}</span></span></button><button class="incoming-notification-close" type="button" data-action="dismiss-incoming-notification" aria-label="${esc(t("closeNotification"))}">${icon("close")}</button>`;
  alert.hidden = false;
  incomingNotificationTimeout = setTimeout(() => { alert.hidden = true; }, 7000);
}

function dismissIncomingMessageAlert() {
  clearTimeout(incomingNotificationTimeout);
  const alert = $("#incoming-notification");
  if (alert) alert.hidden = true;
}

function renderSettings() {
  const content = $("#settings-account-content");
  if (!content) return;
  content.setAttribute("aria-busy", "false");
  const name = displayName();
  const email = auth.user?.email || "";
  const phone = auth.user?.phone || "";
  content.innerHTML = auth.user
    ? `<div class="settings-profile"><span class="profile-avatar">${avatarContents(name, auth.user.user_metadata?.avatar_path || "")}</span><div><strong>${esc(name)}</strong><small>${esc(email || phone)}</small></div></div>
      <button class="settings-account-link" type="button" data-action="open-account-settings"><span>${esc(t("accountSettings"))}</span>${icon("arrow-right")}</button>`
    : `<p class="settings-guest-copy">${esc(t("guestProfileText"))}</p><button class="button button-primary" type="button" data-action="settings-sign-in">${esc(t("signIn"))}</button>`;
  $("#settings-language").value = state.lang;
  $("#settings-theme").value = state.theme;
  $("#settings-transport").value = state.preferences.defaultTransport;
  $("#settings-cost-style").value = state.preferences.defaultCostStyle;
  $("#settings-safety-reminders").checked = state.preferences.safetyReminders;
  safety.renderSettingsContacts();
  pwa.renderInstallSettings();
  syncEnhancedSelects();
}

function renderAccountSettings() {
  const content = $("#account-settings-content");
  if (!content) return;
  const name = displayName();
  const email = auth.user?.email || "";
  const phone = auth.user?.phone || "";
  content.innerHTML = auth.user
    ? `<section class="account-page-identity" aria-label="${esc(t("accountOverview"))}"><div class="settings-profile"><span class="profile-avatar">${avatarContents(name, auth.user.user_metadata?.avatar_path || "")}</span><div><strong>${esc(name)}</strong><small>${esc(email || phone)}</small></div></div>
        <div class="settings-account-identities"><div><span>${esc(t("email"))}</span><strong>${esc(email || t("accountNotAdded"))}</strong></div><div><span>${esc(t("phoneNumber"))}</span><strong>${esc(phone || t("accountNotAdded"))}</strong></div></div></section>
      <section class="account-page-actions" aria-label="${esc(t("accountSettingsHint"))}">
        <details class="settings-account-option"><summary><span>${esc(t("accountChangePassword"))}</span>${icon("chevron-down")}</summary><form id="account-password-form" class="settings-account-form">
          <label>${esc(t("accountCurrentPassword"))}<input name="currentPassword" type="password" autocomplete="current-password" required /></label>
          <label>${esc(t("accountNewPassword"))}<input name="newPassword" type="password" autocomplete="new-password" minlength="8" required /></label>
          <label>${esc(t("accountConfirmPassword"))}<input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" required /></label>
          <div class="error-message" role="alert"></div><button class="button button-primary" type="submit">${esc(t("accountSavePassword"))}</button></form></details>
        <details class="settings-account-option"><summary><span>${esc(t(email ? "accountChangeEmail" : "accountAddEmail"))}</span>${icon("chevron-down")}</summary><form id="account-email-form" class="settings-account-form">
          <p>${esc(t("accountEmailVerification"))}</p><label>${esc(t("accountNewEmail"))}<input name="email" type="email" autocomplete="email" required /></label>
          <label>${esc(t("accountCurrentPassword"))}<input name="currentPassword" type="password" autocomplete="current-password" required /></label>
          <div class="error-message" role="alert"></div><button class="button button-primary" type="submit">${esc(t("accountSendEmailChange"))}</button></form></details></section>
      <details class="account-page-signout"><summary>${esc(t("signOut"))}${icon("chevron-down")}</summary><div class="settings-account-session"><button class="settings-signout" type="button" data-action="sign-out">${esc(t("accountSignOutHere"))}</button><button class="settings-signout settings-signout-all" type="button" data-action="sign-out-all">${esc(t("accountSignOutAll"))}</button><p class="settings-account-session-note">${esc(t("accountSignOutAllHint"))}</p></div></details>`
    : `<div class="account-page-identity"><p class="settings-guest-copy">${esc(t("guestProfileText"))}</p><button class="button button-primary" type="button" data-action="settings-sign-in">${esc(t("signIn"))}</button></div>`;
}

function renderProfileSuggestions() {
  const list = $("#people-suggestions");
  const strip = $("#traveler-strip");
  const stripList = $("#traveler-strip-list");
  const profiles = state.profileSuggestions || [];
  if (list) {
    list.setAttribute("aria-busy", String(state.profileSuggestionsLoading));
    list.innerHTML = state.profileSuggestionsLoading && !profiles.length
      ? `<span class="people-suggestion-skeleton"></span><span class="people-suggestion-skeleton"></span><span class="people-suggestion-skeleton"></span>`
      : profiles.length ? profiles.map((profile) => `<div class="people-suggestion"><button class="people-suggestion-person" type="button" data-action="open-profile" data-id="${esc(profile.id)}"><span class="people-suggestion-avatar">${avatarContents(profile.displayName, profile.avatarPath || "")}</span><span class="people-suggestion-copy"><strong>${esc(profile.displayName)}</strong><small>@${esc(profile.username || "")}</small></span></button><button class="people-follow ${profile.followedByViewer ? "is-following" : ""}" type="button" data-action="toggle-follow" data-id="${esc(profile.id)}" aria-pressed="${Boolean(profile.followedByViewer)}" ${state.pendingFollows.has(profile.id) ? "disabled" : ""}>${esc(t(profile.followedByViewer ? "following" : "follow"))}</button></div>`).join("")
        : `<p class="people-suggestion-empty">${esc(t("noSuggestedTravelers"))}</p>`;
  }
  if (strip && stripList) {
    strip.hidden = state.view !== "feed" || !profiles.length;
    stripList.innerHTML = profiles.map((profile) => `<button class="traveler-bubble" type="button" data-action="open-profile" data-id="${esc(profile.id)}" aria-label="${esc(profile.displayName)} @${esc(profile.username || "")}"><span class="traveler-bubble-ring"><span>${avatarContents(profile.displayName, profile.avatarPath || "")}</span></span><small>${esc(profile.displayName)}</small></button>`).join("");
  }
}

async function loadProfileSuggestions() {
  const requestId = ++state.profileSuggestionsRequestId;
  const viewerId = auth.user?.id || "";
  state.profileSuggestionsLoading = true;
  renderProfileSuggestions();
  try {
    const result = await api("/api/profiles/suggestions");
    if (requestId !== state.profileSuggestionsRequestId || viewerId !== (auth.user?.id || "")) return;
    state.profileSuggestions = result.profiles || [];
  } catch {
    if (requestId !== state.profileSuggestionsRequestId) return;
    state.profileSuggestions = [];
  } finally {
    if (requestId === state.profileSuggestionsRequestId) {
      state.profileSuggestionsLoading = false;
      renderProfileSuggestions();
    }
  }
}

function setPageView(view, { preserveUrl = false } = {}) {
  if (view === "saved") view = "feed"; // Legacy URL resolves through openSavedTrips after authentication.
  const previousView = state.view;
  state.view = view;
  const main = $("#main");
  const settings = $("#settings-view");
  const isEntry = view === "entry";
  const isSettings = view === "settings";
  const isAccountSettings = view === "account-settings";
  const isExplore = view === "explore";
  const isCampaigns = view === "campaigns";
  const isSearchResults = view === "search-results";
  const isSignup = view === "signup";
  const isProfile = view === "profile";
  const isMessages = view === "messages";
  const isNotifications = view === "notifications";
  const isSafety = view === "safety-live";
  if (!isSafety && view !== "explore") safety.leave();
  if (!isMessages && state.messagePoll) { clearInterval(state.messagePoll); state.messagePoll = null; }
  main.classList.toggle("entry-open", isEntry);
  main.classList.toggle("settings-open", isSettings || isAccountSettings);
  main.classList.toggle("account-settings-open", isAccountSettings);
  main.classList.toggle("signup-open", isSignup);
  main.classList.toggle("explore-open", isExplore);
  document.documentElement.classList.toggle("qipi-map-fullscreen", isExplore && window.matchMedia("(max-width: 700px)").matches);
  main.classList.toggle("search-page-open", isSearchResults);
  main.classList.toggle("profile-open", isProfile);
  main.classList.toggle("messages-open", isMessages);
  main.classList.toggle("notifications-open", isNotifications);
  main.classList.toggle("safety-open", isSafety);
  main.classList.toggle("messages-thread-open", isMessages && Boolean(state.conversationId));
  $("#search-filter-panel").hidden = !isSearchResults;
  const searchQuery = $("#search-results-query");
  if (searchQuery) searchQuery.textContent = state.search ? `“${$("#home-search-input")?.value.trim() || state.search}”` : "";
  if (previousView !== view || view !== "feed") clearFeedDraft();
  if (previousView === "messages" && view !== "messages") {
    state.messageSearch = "";
    state.messagePeople = [];
    state.messageHistoryMatches = [];
    state.messageSearchLoading = false;
  }
  if (isSearchResults) syncSearchFilterControls();
  document.querySelectorAll('.rail-nav [data-page-view="feed"], .mobile-nav [data-page-view="feed"]').forEach((item) => item.classList.toggle("active", view === "feed"));
  document.querySelectorAll('.rail-nav [data-page-view="explore"], .mobile-nav [data-page-view="explore"]').forEach((item) => item.classList.toggle("active", isExplore));
  document.querySelectorAll('.rail-nav [data-page-view="campaigns"]').forEach((item) => item.classList.toggle("active", isCampaigns));
  document.querySelectorAll('.rail-nav [data-page-view="trips"], .mobile-nav [data-page-view="trips"]').forEach((item) => item.classList.toggle("active", view === "trips"));
  document.querySelectorAll('.rail-nav [data-page-view="messages"], .mobile-nav [data-page-view="messages"]').forEach((item) => item.classList.toggle("active", isMessages));
  document.querySelectorAll('.rail-nav [data-action="open-settings"], .mobile-nav [data-action="open-settings"]').forEach((item) => item.classList.toggle("active", isSettings || isAccountSettings));
  document.querySelectorAll(".mobile-nav [data-page-view], .mobile-nav [data-action='open-settings']").forEach((item) => {
    if (item.classList.contains("active")) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  document.querySelectorAll(".feed-column > :not(#entry-view):not(#settings-view):not(#account-settings-view):not(#profile-view):not(#signup-view):not(#notifications-view):not(#safety-view)").forEach((section) => {
    section.hidden = isEntry || isSettings || isAccountSettings || isProfile || isSignup || isMessages || isNotifications || isSafety || (section.id === "home-search" && view !== "feed") || (section.id === "routes" && !isExplore) || (isExplore && section.id !== "routes") || (section.id === "search-results-view" && !isSearchResults) || (isSearchResults && section.id !== "search-results-view") || (section.id === "campaigns-view" && !isCampaigns) || (isCampaigns && section.id !== "campaigns-view");
  });
  if (view === "feed") $("#home-search")?.classList.remove("is-hidden");
  $("#entry-view").hidden = !isEntry;
  settings.hidden = !isSettings;
  $("#account-settings-view").hidden = !isAccountSettings;
  $("#profile-view").hidden = !isProfile;
  $("#signup-view").hidden = !isSignup;
  $("#messages-view").hidden = !isMessages;
  $("#notifications-view").hidden = !isNotifications;
  $("#safety-view").hidden = !isSafety;
  if (isSettings) renderSettings();
  if (isAccountSettings) renderAccountSettings();
  if (isProfile) renderProfile();
  if (isMessages && !auth.user) renderMessagesSignIn();
  renderRoutes();
  renderProfileSuggestions();
  if (isEntry) document.documentElement.removeAttribute("data-entry-pending");
  document.documentElement.removeAttribute("data-profile-pending");
  if (!explicitNavigation && (preserveUrl || historyRestoring || historyPreserving)) markCurrent(view);
  else pushPage(view);
  previousHomeSearchScroll = 0;
  if (!historyRestoring) window.scrollTo({ top: 0, behavior: "instant" });
}

function setSettingsView(open) { setPageView(open ? "settings" : "feed"); }

function fromUserNavigation(callback) {
  locationRestoreRequestId += 1;
  const resolveBack = pendingBackResolve;
  pendingBackAction = null;
  pendingBackResolve = null;
  resolveBack?.();
  historyRestoring = false;
  historyPreserving = false;
  explicitNavigation = true;
  try { return callback(); }
  finally { explicitNavigation = false; }
}

async function openSettings() {
  closeDialogs();
  setSettingsView(true);
  if (auth.user) {
    renderSettingsAccountLoading();
    await refreshMe();
    renderSettings();
    await safety.loadContactsForSettings();
  } else {
    safety.renderSettingsContacts();
  }
}

async function openAccountSettings() {
  closeDialogs();
  setPageView("account-settings");
  if (auth.user) {
    await refreshMe();
    renderAccountSettings();
  }
}

async function refreshMe() {
  if (!auth.user) { state.me = null; return; }
  try {
    const { profile } = await api("/api/me/profile", { method: "PUT" });
    state.me = { ...await api("/api/me"), profile };
  }
  catch { state.me = null; }
}

async function syncAccountSavedTrips() {
  const userId = auth.user?.id;
  if (!userId) return false;
  try {
    const guestIds = [...new Set(state.guestSavedTrips)];
    for (let offset = 0; offset < guestIds.length; offset += 100) {
      await api("/api/me/saved/import", {
        method: "POST",
        data: { tripIds: guestIds.slice(offset, offset + 100) }
      });
      if (auth.user?.id !== userId) return false;
    }
    const result = await api("/api/me/saved");
    if (auth.user?.id !== userId) return false;
    const previousSaved = new Set(state.savedTrips);
    state.savedTrips = result.tripIds || [];
    state.guestSavedTrips = [];
    try { localStorage.removeItem("qipi:saved-trips"); } catch {}
    if (state.view === "profile" && state.profileTab === "saved") await loadSavedTrips();
    for (const id of new Set([...previousSaved, ...state.savedTrips])) patchPostControls(id);
    return true;
  } catch (error) {
    toast(error.message || t("failed"));
    return false;
  }
}

async function navigateToView(view) {
  if (view === "safety") return safety.openExploreMap();
  if (view === "safety-live") return safety.openLive();
  if (view === "feed") {
    setSearch("");
    state.searchProfiles = [];
    state.searchTrips = [];
    state.searchTripsLoading = false;
    state.searchFilters = { upcoming: false, routeId: "", transport: "" };
    renderFilter();
    closeDesktopSearch();
    return openFeedPage();
  }
  if (view === "explore") return openExplorePage();
  if (view === "campaigns") return openCampaignsPage();
  if (view === "trips") return openTripsPage();
  if (view === "saved") return openSavedTrips();
  if (view === "settings") return openSettings();
  if (view === "account-settings") return openAccountSettings();
  if (view === "messages") return openMessages();
  if (view === "notifications") {
    state.notificationReturnView = state.view === "notifications" ? state.notificationReturnView : state.view;
    setPageView("notifications");
    renderChatNotifications();
    if (auth.user) await refreshChatNotifications();
    return;
  }
  if (view === "search-results") {
    setPageView(view);
    renderSearchResultsLoading();
    return loadSearchResults();
  }
  setPageView(view);
}

function goBackOrNavigate(fallbackView, afterBack = null) {
  if (canGoBack()) {
    pendingBackAction = afterBack;
    return new Promise((resolve) => {
      pendingBackResolve = resolve;
      history.back();
    });
  }

  if (fallbackView === "messages") state.conversationId = "";
  replacePage(fallbackView);
  return Promise.resolve(navigateToView(fallbackView)).then(() => afterBack?.());
}

async function restoreBrowserLocation() {
  const requestId = ++locationRestoreRequestId;
  historyRestoring = true;
  const previousView = state.view;
  const query = new URLSearchParams(location.search);
  const view = viewFromLocation(Boolean(profileIdFromLocation()));
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const messageMatch = path.match(/^\/messages(?:\/([^/]+))?$/);
  const postMatch = path.match(/^\/post\/([^/]+)$/);
  const routeId = query.get("route");
  const tripIdFromQuery = query.get("trip");
  try {
    closeDialogs();
    if (previousView === "search-results" && view !== "search-results") {
      state.filter = "";
      state.searchFilters = { upcoming: false, routeId: "", transport: "" };
      state.searchProfiles = [];
      state.searchTrips = [];
      state.searchTripsLoading = false;
      setSearch("");
      syncSearchFilterControls();
      closeDesktopSearch();
    }
    state.routeRequestId += 1;
    state.tripRequestId += 1;
    state.profileRequestId += 1;
    state.profileEditing = false;

    if (view !== "profile") {
      state.profile = null;
      state.profileId = "";
      state.profileUsername = "";
    } else if (previousView !== "profile") {
      state.profileReturnView = previousView === "entry" ? "feed" : previousView;
    }

    if (view === "profile") {
      const profileId = profileIdFromLocation();
      if (profileId) await openProfile(profileId, false, query.get("tab") || "posts");
      else setPageView("feed", { preserveUrl: true });
    } else if (view === "messages") {
      let conversationId = "";
      try { conversationId = messageMatch?.[1] ? decodeURIComponent(messageMatch[1]) : ""; } catch { conversationId = messageMatch?.[1] || ""; }
      await openMessages(conversationId);
    } else if (view === "search-results") {
      state.search = (query.get("q") || "").trim().toLocaleLowerCase();
      setPageView("search-results", { preserveUrl: true });
      renderSearchResultsLoading();
      await loadSearchResults();
    } else if (view === "saved") {
      if (auth.user) await openProfile(auth.user.id, false, "saved");
      else {
        setPageView("feed", { preserveUrl: true });
        pendingAction = openSavedTrips;
        openAuth("signin");
      }
    } else if (view === "settings") await openSettings();
    else if (view === "account-settings") await openAccountSettings();
    else if (view === "notifications") {
      setPageView("notifications", { preserveUrl: true });
      renderChatNotifications();
      if (auth.user) await refreshChatNotifications();
    }
    else if (view === "explore") await openExplorePage();
    else if (view === "campaigns") await openCampaignsPage();
    else if (view === "trips") await openTripsPage();
    else if (view === "signup") setPageView("signup", { preserveUrl: true });
    else if (view === "safety-live") await safety.openLive();
    else if (view === "entry") setPageView("entry", { preserveUrl: true });
    else if (postMatch || tripIdFromQuery) setPageView("feed", { preserveUrl: true });
    else await openFeedPage();

    if (requestId !== locationRestoreRequestId) return;
    if (routeId) await openRoute(routeId, false);
    else if (postMatch || tripIdFromQuery) {
      let tripId = postMatch?.[1] || tripIdFromQuery;
      try { tripId = decodeURIComponent(tripId); } catch {}
      await openTrip(tripId, false);
    }
  } finally {
    if (requestId !== locationRestoreRequestId) return;
    historyRestoring = false;
    const afterBack = pendingBackAction;
    const resolveBack = pendingBackResolve;
    pendingBackAction = null;
    pendingBackResolve = null;
    if (afterBack) await afterBack();
    resolveBack?.();
  }
}

window.addEventListener("popstate", restoreBrowserLocation);

function messageAvatar(profile) {
  return `<span class="profile-avatar message-avatar">${avatarContents(profile.displayName || "Traveler", profile.avatarPath || "")}</span>`;
}

function renderMessagesSignIn() {
  const content = $("#messages-content");
  if (!content) return;
  content.setAttribute("aria-busy", "false");
  content.innerHTML = `<section class="messages-gate"><span class="messages-gate-icon">${icon("chat")}</span><h2>${esc(t("messagesSignInTitle"))}</h2><p>${esc(t("messagesSignInCopy"))}</p><button class="button button-primary" type="button" data-action="messages-sign-in">${esc(t("signIn"))}</button></section>`;
}

function messageListMarkup({ inboxLoading = false, inboxError = false } = {}) {
  const conversations = state.conversations;
  const query = state.messageSearch.trim().toLocaleLowerCase();
  if (query) {
    if (query.length < 2) return `<p class="message-search-empty">${esc(t("messageSearchTypeMore"))}</p>`;
    const people = state.messagePeople.filter((profile) => profile.id !== auth.user?.id);
    const history = state.messageHistoryMatches;
    const results = [];
    if (people.length) results.push(`<section class="message-search-group"><h2>${esc(t("messageSearchPeopleHeading"))}</h2>${people.map((profile) => `<button class="message-search-hit" type="button" data-action="open-message" data-id="${esc(profile.id)}">${messageAvatar(profile)}<span class="message-search-hit-copy"><strong>${esc(profile.displayName || profile.username || t("traveler"))}</strong><small>@${esc(profile.username || "")}</small></span></button>`).join("")}</section>`);
    if (history.length) results.push(`<section class="message-search-group"><h2>${esc(t("messageSearchHistoryHeading"))}</h2>${history.map((item) => `<button class="message-search-hit" type="button" data-action="open-conversation" data-id="${esc(item.conversationId)}">${messageAvatar(item.profile)}<span class="message-search-hit-copy"><strong>${esc(item.profile.displayName || item.profile.username || t("traveler"))}</strong><small>${esc(item.body)}</small></span></button>`).join("")}</section>`);
    if (state.messageSearchLoading) return `<div class="message-search-loading" role="status">${esc(t("messageSearchLoading"))}</div>`;
    return results.length ? `<div class="message-search-results">${results.join("")}</div>` : `<p class="message-search-empty">${esc(t("messageSearchEmpty"))}</p>`;
  }
  return inboxLoading
    ? `<div class="message-inbox-skeleton" aria-hidden="true">${Array.from({ length: 3 }, () => `<div class="message-conversation-skeleton"><i></i><span><b></b><b></b></span><em></em></div>`).join("")}</div>`
    : inboxError
      ? `<div class="message-inbox-error"><p>${esc(t("feedLoadError"))}</p><button class="button button-ghost" type="button" data-action="retry-messages">${esc(t("retry"))}</button></div>`
    : conversations.length
      ? `<div class="message-inbox">${conversations.map((item) => `<button class="message-conversation ${item.id === state.conversationId ? "is-active" : ""}" type="button" data-action="open-conversation" data-id="${esc(item.id)}" ${item.id === state.conversationId ? 'aria-current="true"' : ""}>${messageAvatar(item.profile)}<span class="message-conversation-copy"><strong>${esc(item.profile.displayName || item.profile.username || t("traveler"))}</strong><small>${esc(item.lastMessage?.body || t("startConversation"))}</small></span>${item.unreadCount ? `<b class="message-unread">${item.unreadCount > 99 ? "99+" : item.unreadCount}</b>` : ""}<time>${esc(item.lastMessage?.created_at ? new Intl.DateTimeFormat(state.lang, { month: "short", day: "numeric" }).format(new Date(item.lastMessage.created_at)) : "")}</time></button>`).join("")}</div>`
      : `<section class="messages-gate"><span class="messages-gate-icon">${icon("chat")}</span><h2>${esc(t("noConversations"))}</h2><p>${esc(t("startConversation"))}</p><a class="button button-primary" href="/explore" data-page-view="explore">${esc(t("explore"))}</a></section>`;
}

function renderMessageSidebarList() {
  const current = $("#message-inbox-list");
  if (!current) return;
  const scrollTop = current.scrollTop;
  current.innerHTML = messageListMarkup();
  current.scrollTop = scrollTop;
}

function renderMessageInbox({ loading = false, inboxLoading = loading, threadLoading = loading, inboxError = false } = {}) {
  const content = $("#messages-content");
  if (!content) return;
  content.setAttribute("aria-busy", String(loading));
  const list = messageListMarkup({ inboxLoading, inboxError });
  const messageSearchLabel = t("messageSearchPlaceholder");
  content.innerHTML = `<div class="messages-layout ${state.conversationId ? "has-active-conversation" : ""}"><aside class="message-sidebar"><header class="message-sidebar-head"><label class="message-search-field"><svg class="heroicon" aria-hidden="true"><use href="/icons.svg#search"></use></svg><input id="message-search" type="text" inputmode="search" autocomplete="off" placeholder="${esc(messageSearchLabel)}" aria-label="${esc(messageSearchLabel)}" value="${esc(state.messageSearch)}" /><button class="message-search-clear" type="button" data-action="clear-message-search" aria-label="${esc(t("clearSearch"))}" ${state.messageSearch ? "" : "hidden"}>${icon("close")}</button></label></header><div id="message-inbox-list" class="message-inbox-list">${list}</div></aside>${state.conversationId ? `<div class="message-thread-pane">${threadLoading ? `<div class="message-thread-skeleton" aria-hidden="true"><header class="message-thread-skeleton-head"><span class="message-thread-skeleton-back"></span><span class="message-thread-skeleton-profile"><i></i><i></i></span></header><div class="message-thread-skeleton-history"><i></i><i class="is-mine"></i><i></i><i class="is-mine"></i></div><div class="message-thread-skeleton-composer"><i></i><b></b></div></div>` : renderMessageThreadMarkup()}</div>` : `<section class="message-welcome"><span>${icon("chat")}</span><p>${esc(t("selectConversation"))}</p></section>`}</div>`;
  const history = $("#message-history");
  if (history) history.scrollTop = history.scrollHeight;
}

function renderConversation({ loading = false } = {}) {
  const history = $("#message-history");
  if (loading || !history) { renderMessageInbox({ loading }); return; }
  const atBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 80;
  history.innerHTML = state.messages.map(messageBubbleMarkup).join("") || `<p class="message-empty-thread">${esc(t("startConversation"))}</p>`;
  if (atBottom || state.messages.at(-1)?.sender_id === auth.user?.id) history.scrollTop = history.scrollHeight;
  renderMessageSidebarList();
}

function updateConversationPreview(message) {
  if (!message) return;
  const next = state.conversations.map((conversation) => conversation.id === state.conversationId
    ? { ...conversation, updatedAt: message.created_at, lastMessage: message, unreadCount: 0 }
    : conversation)
    .sort((a, b) => new Date(b.updatedAt || b.lastMessage?.created_at || 0) - new Date(a.updatedAt || a.lastMessage?.created_at || 0));
  syncConversations(next);
}

function messageBodyMarkup(body) {
  const value = String(body || "");
  const pattern = /https?:\/\/[^\s]+\/safety\/live#[A-Za-z0-9_-]{40,100}/g;
  let html = "", offset = 0;
  for (const match of value.matchAll(pattern)) {
    html += esc(value.slice(offset, match.index));
    try {
      const url = new URL(match[0]);
      if (url.origin === location.origin || url.origin === "https://qipi.vercel.app") {
        html += `<a href="${esc(url.href)}">Open shared location</a>`;
      } else html += esc(match[0]);
    } catch { html += esc(match[0]); }
    offset = match.index + match[0].length;
  }
  return html + esc(value.slice(offset));
}

function messageBubbleMarkup(item) {
  const isMine = item.sender_id === auth.user?.id;
  return `<div class="message-bubble ${isMine ? "is-mine" : ""}" data-message-id="${esc(item.id)}"><p>${messageBodyMarkup(item.body)}</p><time>${esc(new Intl.DateTimeFormat(state.lang, { hour: "numeric", minute: "2-digit" }).format(new Date(item.created_at)))}${isMine ? `<span class="message-read-state" aria-label="${esc(t(item.read_at ? "messageRead" : "messageSent"))}">${esc(t(item.read_at ? "messageRead" : "messageSent"))}</span>` : ""}</time></div>`;
}

function renderMessageThreadMarkup() {
  const profile = state.conversationProfile;
  if (!profile) return `<section class="message-welcome"><span>${icon("chat")}</span><p>${esc(t("startConversation"))}</p></section>`;
  const messages = state.messages;
  return `<section class="message-thread"><header class="message-thread-head"><button type="button" class="message-thread-back" data-action="messages-back" aria-label="${esc(t("messages"))}">${icon("arrow-left")}</button><a class="message-thread-profile" href="/${encodeURIComponent(profile.username || profile.id)}" data-action="open-profile" data-id="${esc(profile.id)}"><span><strong>${esc(profile.displayName || profile.username)}</strong><small>@${esc(profile.username || "")}</small></span></a></header><div class="message-history" id="message-history" aria-live="polite">${messages.map(messageBubbleMarkup).join("") || `<p class="message-empty-thread">${esc(t("startConversation"))}</p>`}</div><form class="message-composer" id="message-form"><label class="visually-hidden" for="message-input">${esc(t("messagePlaceholder"))}</label><textarea id="message-input" name="body" rows="1" maxlength="2000" required placeholder="${esc(t("messagePlaceholder"))}"></textarea><button class="button button-primary" type="submit" aria-label="${esc(t("sendMessage"))}">${icon("arrow-up-right")}</button></form></section>`;
}

async function openMessages(conversationId = "", { useCachedInbox = false } = {}) {
  if (state.messagePoll) { clearInterval(state.messagePoll); state.messagePoll = null; }
  const cachedConversationId = state.conversationId;
  if (conversationId !== cachedConversationId) {
    state.messageSearch = "";
    state.messagePeople = [];
    state.messageHistoryMatches = [];
    state.messageSearchLoading = false;
  }
  const hasCachedThread = Boolean(conversationId && cachedConversationId === conversationId && state.conversationProfile);
  state.conversationId = conversationId;
  const requestId = ++state.messageRequestId;
  setPageView("messages");
  if (!auth.user) { renderMessagesSignIn(); return; }
  if (conversationId) {
    if (!hasCachedThread) {
      state.conversationProfile = null;
      state.messages = [];
    }
    renderMessageInbox({ loading: !hasCachedThread, inboxLoading: !state.conversations.length, threadLoading: !hasCachedThread });
  }
  else renderMessageInbox({ loading: true });
  let inboxSettled = useCachedInbox;
  const inboxRequest = useCachedInbox
    ? Promise.resolve({ result: { conversations: state.conversations } })
    : api("/api/conversations").then(
      (result) => { inboxSettled = true; return { result }; },
      (error) => { inboxSettled = true; return { error }; }
    );
  if (conversationId) {
    let threadReady = hasCachedThread;
    if (!useCachedInbox) {
      inboxRequest.then((inbox) => {
        if (requestId !== state.messageRequestId || state.view !== "messages") return;
        if (inbox.error) {
          if (threadReady) renderMessageInbox({ inboxError: true, loading: !state.conversationProfile, threadLoading: false });
        }
        else {
          syncConversations(inbox.result.conversations);
          if (threadReady) renderMessageInbox({ loading: !state.conversationProfile, threadLoading: false });
        }
      });
    }
    try {
      // Let a deep-linked thread appear as soon as its messages arrive; the inbox
      // summary is independent and should not hold the conversation pane open.
      const result = await api(`/api/messages/${encodeURIComponent(conversationId)}`);
      if (requestId !== state.messageRequestId || state.view !== "messages") return;
      state.messages = result.messages || [];
      state.conversationProfile = result.profile;
      threadReady = true;
      const inbox = inboxSettled ? await inboxRequest : null;
      syncConversations(inbox?.result?.conversations || state.conversations);
      renderMessageInbox({ inboxLoading: !inbox && !state.conversations.length, inboxError: Boolean(inbox?.error), threadLoading: false });
      state.messagePoll = setInterval(() => refreshConversation(requestId), 6000);
    } catch (error) {
      if (requestId !== state.messageRequestId) return;
      const content = $("#messages-content");
      content.setAttribute("aria-busy", "false");
      content.innerHTML = `<div class="feed-load-error" role="alert"><p>${esc(error.message || t("failed"))}</p><button class="button button-ghost" type="button" data-action="retry-messages">${esc(t("retry"))}</button></div>`;
    }
    return;
  }
  try {
    const inbox = await inboxRequest;
    if (requestId !== state.messageRequestId || state.view !== "messages") return;
    if (inbox.error) throw inbox.error;
    syncConversations(inbox.result.conversations);
    renderMessageInbox();
    state.messagePoll = setInterval(() => refreshInbox(requestId), 10000);
  } catch (error) {
    if (requestId !== state.messageRequestId) return;
    const content = $("#messages-content");
    content.setAttribute("aria-busy", "false");
    content.innerHTML = `<div class="feed-load-error" role="alert"><p>${esc(error.message || t("failed"))}</p><button class="button button-ghost" type="button" data-action="retry-messages">${esc(t("retry"))}</button></div>`;
  }
}

async function refreshConversation(requestId) {
  if (requestId !== state.messageRequestId || state.view !== "messages" || !state.conversationId) return;
  try {
    const result = await api(`/api/messages/${encodeURIComponent(state.conversationId)}`);
    if (requestId !== state.messageRequestId || state.view !== "messages") return;
    syncConversations(state.conversations, { updateSidebar: true });
    const currentState = state.messages.map(({ id, read_at }) => `${id}:${read_at || ""}`).join("|");
    const nextMessages = result.messages || [];
    const nextState = nextMessages.map(({ id, read_at }) => `${id}:${read_at || ""}`).join("|");
    if (currentState !== nextState) {
      const input = $("#message-input");
      const draft = input?.value || "";
      const hadFocus = input === document.activeElement;
      const selectionStart = input?.selectionStart ?? draft.length;
      const selectionEnd = input?.selectionEnd ?? draft.length;
      state.messages = nextMessages;
      state.conversationProfile = result.profile;
      updateConversationPreview(state.messages.at(-1));
      renderConversation();
      const nextInput = $("#message-input");
      if (nextInput) {
        nextInput.value = draft;
        if (hadFocus) {
          nextInput.focus({ preventScroll: true });
          nextInput.setSelectionRange(selectionStart, selectionEnd);
        }
      }
    }
  } catch { /* Polling is best effort; the next refresh or user action retries. */ }
}

async function refreshInbox(requestId) {
  if (requestId !== state.messageRequestId || state.view !== "messages" || state.conversationId) return;
  try {
    const result = await api("/api/conversations");
    if (requestId !== state.messageRequestId || state.view !== "messages") return;
    if (syncConversations(result.conversations)) renderMessageInbox();
  } catch { /* Inbox refresh is best effort. */ }
}

// Route and trip actions.
async function openRoute(id, deepLink = true) {
  const requestId = ++state.routeRequestId;
  if (deepLink) setLink("route", id);
  showDialogLoading("route-dialog", "route-dialog-title");
  try {
    const { route, updates } = await api(`/api/routes/${encodeURIComponent(id)}`);
    if (requestId !== state.routeRequestId) return;
    event("route_viewed", id);
    showDialog("route-dialog", `
      <p class="dialog-kicker">${esc(t("routeGuide"))} / ${esc(label(route.label))}</p><h2 id="route-dialog-title">${esc(label(route.title))}</h2><p class="dialog-intro">${esc(label(route.summary))}</p>
      <div class="detail-facts"><span class="fact-pill">${icon("clock")} ${esc(label(route.duration))}</span><span class="fact-pill">${icon("truck")} ${esc(label(route.mode))}</span><span class="fact-pill">${icon("sparkles")} ${esc(label(route.level))}</span></div>
      <div class="dialog-section"><h3>${esc(t("routeStops"))}</h3><ol class="stop-list">${route.stops.map((stop) => `<li>${esc(label(stop))}</li>`).join("")}</ol></div>
      <div class="dialog-section"><h3>${esc(t("costChecklist"))}</h3><ul class="stop-list">${route.costChecklist.map((cost) => `<li>${esc(label(cost))}</li>`).join("")}</ul></div>
      <div class="note-box"><strong>${esc(t("routeNote"))}</strong>${esc(label(route.note))}</div>
      <p class="source-line">${esc(t("reviewed"))}: ${esc(dateLabel(route.reviewedAt))} · <a href="${esc(route.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(t("routeSource"))} ${icon("arrow-up-right")}</a></p>
      <div class="dialog-actions"><a class="button button-ghost" href="${esc(route.mapUrl)}" target="_blank" rel="noopener noreferrer">${esc(t("openMap"))} ${icon("arrow-up-right")}</a><button class="button button-primary" type="button" data-action="show-route-trips" data-id="${esc(id)}">${esc(t("findTripsHere"))} ${icon("arrow-right")}</button></div>
      <div class="dialog-section"><h3>${esc(t("recentNotes"))}</h3><div class="updates-list">${updates.length ? updates.map((update) => `<div class="update-item"><strong>${esc(update.nickname)}</strong><small>${esc(dateLabel(update.visitedOn))} · ${esc(t(update.condition === "mixed" ? "mixedCondition" : update.condition))}</small><p>${esc(update.note)}</p></div>`).join("") : `<p class="small-copy">${esc(t("noNotes"))}</p>`}</div><div class="dialog-actions"><button class="plain-button" type="button" data-action="open-update" data-id="${esc(id)}">${esc(t("addRouteNote"))} ${icon("arrow-up-right")}</button><button class="plain-button danger-link" type="button" data-action="open-report" data-type="route" data-id="${esc(id)}">${esc(t("reportRoute"))}</button></div></div>
      <p class="small-copy">${esc(t("routeNotLive"))}</p>`);
  } catch (error) { if (requestId === state.routeRequestId) { renderDialogError("route-dialog", "retry-route", id); toast(error.message || t("failed")); } }
}

async function openTrip(id, deepLink = true) {
  const requestId = ++state.tripRequestId;
  if (deepLink) setLink("trip", id);
  showDialogLoading("trip-dialog", "trip-dialog-title");
  try {
    const { trip } = await api(`/api/trips/${encodeURIComponent(id)}`);
    if (requestId !== state.tripRequestId) return;
    event("trip_viewed", id);
    let requestStatus = state.me?.requests.find((request) => request.trip.id === id)?.status || "";
    const ownRequest = state.requestKeys[id];
    if (!requestStatus && ownRequest) {
      try {
        const result = await api(`/api/trips/${encodeURIComponent(id)}/requests/${encodeURIComponent(ownRequest.id)}`, { headers: { "x-request-token": ownRequest.token } });
        requestStatus = result.request.status;
      } catch { requestStatus = ""; }
    }
    if (requestId !== state.tripRequestId) return;
    const isHost = Boolean(state.hostKeys[id] || state.me?.trips.some((owned) => owned.id === id));
    const statusText = requestStatus ? t(requestStatus === "approved" ? "requestApproved" : requestStatus === "declined" ? "requestDeclined" : "requestPending") : "";
    const primary = trip.kind === "story" ? "" : isHost
      ? `<button class="button button-primary" type="button" data-action="manage-trip" data-id="${esc(id)}">${esc(t("manageRequests"))} ${icon("arrow-up-right")}</button>`
      : requestStatus
        ? `<span class="status-chip ${esc(requestStatus)}">${esc(statusText)}</span>`
        : trip.status === "closed"
          ? `<span class="status-chip closed">${esc(t("closedTrip"))}</span>`
          : trip.availableSpots === 0
            ? ""
            : `<button class="button button-primary" type="button" data-action="join-trip" data-id="${esc(id)}">${esc(t("joinTrip"))} ${icon("arrow-up-right")}</button>`;
    showDialog("trip-dialog", `
      <p class="dialog-kicker">${esc(trip.destination || label(routeFor(trip.routeId)?.title))} / ${esc(dateLabel(trip.createdAt?.slice(0, 10) || trip.date))}</p><h2 id="trip-dialog-title">${esc(trip.title)}</h2><p class="dialog-intro">${esc(t("hostedBy"))} ${esc(trip.hostName)}${trip.kind === "story" ? "" : ` · ${esc(trip.availableSpots)} ${esc(t("spots"))}`}</p>
      ${trip.kind === "story" ? "" : `<div class="detail-facts"><span class="fact-pill">${icon("clock")} ${esc(trip.departureTime)}</span><span class="fact-pill">${icon("truck")} ${esc(trip.transport === "motorbike" ? t("motorbike") : trip.transport === "car" ? t("car") : t("mixed"))}</span><span class="fact-pill">${icon("users")} ${esc(trip.costStyle === "shared" ? t("sharedCosts") : trip.costStyle === "free" ? t("freeTrip") : t("ownCosts"))}</span></div><div class="dialog-section"><h3>${esc(t("meetingArea"))}</h3><p class="dialog-intro">${esc(trip.meetingArea)}</p></div>`}
      <div class="dialog-section"><h3>${trip.kind === "story" ? "Story" : esc(t("aboutTrip"))}</h3><p class="dialog-intro">${esc(trip.notes || "—")}</p></div>
      ${trip.kind === "story" ? "" : `<div class="note-box">${esc(t("noContact"))}</div>`}
      <div class="dialog-actions">${primary}<button class="button button-ghost" type="button" data-action="share-trip" data-id="${esc(id)}">${esc(t("shareTrip"))} ${icon("arrow-up-right")}</button></div>
      <div id="requests-panel"></div>
      <div class="dialog-section"><div class="dialog-actions">${isHost && trip.status === "open" ? `<button class="plain-button" type="button" data-action="close-trip" data-id="${esc(id)}">${esc(t("closeTrip"))}</button>` : ""}<button class="plain-button danger-link" type="button" data-action="open-report" data-type="trip" data-id="${esc(id)}">Report post</button></div></div>`);
  } catch (error) { if (requestId === state.tripRequestId) { renderDialogError("trip-dialog", "retry-trip", id); toast(error.message || t("failed")); } }
}

function renderCommentsDialog() {
  const tripId = state.commentsTripId;
  const trip = [...state.trips, ...state.searchTrips, ...state.savedTripRecords, ...(state.profile?.trips || [])].find((item) => item.id === tripId);
  const title = trip?.title || t("comments");
  const renderComment = (comment, isReply = false) => `<article class="comment-item ${isReply ? "comment-reply" : ""}">
    <span class="comment-avatar">${avatarContents(comment.displayName, comment.avatarPath || "")}</span>
    <div class="comment-copy"><div class="comment-bubble"><strong>${esc(comment.displayName || t("traveler"))}</strong><p>${esc(comment.body)}</p></div>
      <div class="comment-actions"><time datetime="${esc(comment.createdAt)}">${esc(comment.createdAt ? new Intl.DateTimeFormat(state.lang === "km" ? "km-KH" : state.lang === "zh" ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(comment.createdAt)) : "")}</time>${!isReply ? `<button class="comment-reply-button" type="button" data-action="reply-comment" data-id="${esc(tripId)}" data-parent-id="${esc(comment.id)}" data-author="${esc(comment.displayName)}">${esc(t("reply"))}</button>` : ""}</div>
      ${comment.replies?.length ? `<div class="comment-replies">${comment.replies.map((reply) => renderComment(reply, true)).join("")}</div>` : ""}
    </div></article>`;
  const commentsMarkup = state.comments.length
    ? state.comments.map((comment) => renderComment(comment)).join("")
    : `<div class="comments-empty"><span>${icon("chat")}</span><strong>${esc(t("noComments"))}</strong><p>${esc(t("beFirstToComment"))}</p></div>`;
  const replyMarkup = state.commentsReplyTo
    ? `<div class="comment-replying"><span>${esc(t("replyingTo").replace("{name}", state.commentsReplyTo.author))}</span><button type="button" data-action="cancel-comment-reply" aria-label="${esc(t("cancelReply"))}">${icon("close")}</button></div>`
    : "";
  const markup = `<section class="comments-dialog-content" aria-label="${esc(t("comments"))}" aria-busy="false">
    <header class="comments-heading"><h2 id="comments-dialog-title">${esc(t("comments"))}</h2><p>${esc(title)}</p></header>
    <div class="comments-list" aria-live="polite">${commentsMarkup}</div>
    <form class="comment-composer" id="comment-form" data-trip-id="${esc(tripId)}">${replyMarkup}<div class="comment-composer-row"><span class="comment-composer-avatar">${avatarContents(displayName() || "Q", auth.user?.user_metadata?.avatar_path || "")}</span><label class="visually-hidden" for="comment-body">${esc(t("writeComment"))}</label><textarea id="comment-body" name="body" rows="1" maxlength="500" placeholder="${esc(t("writeComment"))}" required>${esc(state.commentsDraft || "")}</textarea><button class="comment-send-button" type="submit" aria-label="${esc(t("postComment"))}" title="${esc(t("postComment"))}">${icon("send")}</button></div><div class="error-message" role="alert"></div></form>
  </section>`;
  const dialog = $("#comments-dialog");
  const scrollTop = dialog?.querySelector(".comments-list")?.scrollTop || 0;
  if (dialog?.open) dialog.querySelector("#comments-dialog-content").innerHTML = markup;
  else showDialog("comments-dialog", markup);
  const list = dialog?.querySelector(".comments-list");
  if (list) list.scrollTop = scrollTop;
}

async function openComments(tripId) {
  const requestId = ++state.commentsRequestId;
  state.commentsTripId = tripId;
  state.commentsReplyTo = null;
  state.commentsDraft = "";
  state.comments = [];
  state.commentsCount = 0;
  const trip = [...state.trips, ...state.searchTrips, ...state.savedTripRecords, ...(state.profile?.trips || [])].find((item) => item.id === tripId);
  const loadingRows = Array.from({ length: 4 }, () => `<div class="comments-skeleton-row"><i></i><span><b></b><em></em><small></small></span></div>`).join("");
  showDialog("comments-dialog", `<section class="comments-dialog-content comments-dialog-loading" aria-label="${esc(t("comments"))}" aria-busy="true">
    <header class="comments-heading"><h2 id="comments-dialog-title">${esc(t("comments"))}</h2><p>${esc(trip?.title || t("comments"))}</p></header>
    <div class="comments-list" aria-label="${esc(t("loading"))}"><div class="comments-loading">${loadingRows}</div></div>
    <div class="comment-composer comment-composer-loading" aria-hidden="true"><span></span><i></i><b></b></div>
  </section>`);
  const dialog = $("#comments-dialog");
  if (dialog) dialog.setAttribute("aria-busy", "true");
  try {
    const { comments, commentsCount } = await api(`/api/trips/${encodeURIComponent(tripId)}/comments`);
    if (requestId !== state.commentsRequestId) return;
    state.comments = comments || [];
    state.commentsCount = Number(commentsCount) || 0;
    renderCommentsDialog();
    if (dialog) dialog.setAttribute("aria-busy", "false");
    const list = $(".comments-list");
    if (list) list.scrollTop = list.scrollHeight;
  } catch (error) {
    if (requestId !== state.commentsRequestId) return;
    const content = $("#comments-dialog-content");
    renderCommentsDialog();
    const list = content?.querySelector(".comments-list");
    if (list) list.innerHTML = `<div class="feed-load-error" role="alert"><p>${esc(error.message || t("failed"))}</p><button class="button button-ghost" type="button" data-action="retry-comments" data-id="${esc(tripId)}">${esc(t("retry"))}</button></div>`;
    if (dialog) dialog.setAttribute("aria-busy", "false");
  }
}

function updateCommentCount(tripId, count) {
  const update = (trip) => trip.id === tripId ? { ...trip, commentsCount: count } : trip;
  state.trips = state.trips.map(update);
  state.searchTrips = state.searchTrips.map(update);
  state.savedTripRecords = state.savedTripRecords.map(update);
  if (state.profile) state.profile = { ...state.profile, trips: (state.profile.trips || []).map(update) };
  patchPostControls(tripId);
}

// Keep existing post cards and decoded images mounted while their small controls change.
function patchPostControls(tripId) {
  const trip = [...state.trips, ...state.searchTrips, ...state.savedTripRecords, ...(state.profile?.trips || [])].find((item) => item.id === tripId);
  if (!trip) return;
  const liked = Boolean(trip.likedByViewer);
  const saved = state.savedTrips.includes(tripId);
  const pending = state.pendingLikes.has(tripId);
  document.querySelectorAll(".trip-card[data-trip-id]").forEach((card) => {
    if (card.dataset.tripId !== tripId) return;
    const like = card.querySelector(".post-like");
    if (like) {
      like.classList.toggle("liked", liked);
      like.setAttribute("aria-pressed", String(liked));
      like.setAttribute("aria-busy", String(pending));
      like.setAttribute("aria-label", t(liked ? "unlike" : "like"));
      like.disabled = pending;
      const count = like.querySelector(".like-count");
      if (count) count.textContent = String(Number(trip.likesCount) || 0);
    }
    const save = card.querySelector(".post-save");
    if (save) {
      save.classList.toggle("saved", saved);
      save.setAttribute("aria-pressed", String(saved));
      save.setAttribute("aria-label", t(saved ? "unsave" : "save"));
    }
    const comments = card.querySelector(".comment-count");
    if (comments) comments.textContent = String(Number(trip.commentsCount) || 0);
  });
}

function patchPostJoinAction(tripId) {
  const trip = [...state.trips, ...state.searchTrips, ...state.savedTripRecords, ...(state.profile?.trips || [])].find((item) => item.id === tripId);
  if (!trip) return;
  const template = document.createElement("template");
  template.innerHTML = tripCardMarkup(trip);
  const fresh = template.content.querySelector(".post-join-action");
  document.querySelectorAll(".trip-card[data-trip-id]").forEach((card) => {
    if (card.dataset.tripId !== tripId) return;
    const current = card.querySelector(".post-join-action");
    if (current && fresh) current.replaceWith(fresh.cloneNode(true));
    else if (current) current.remove();
    else if (fresh) card.querySelector(".post-actions")?.append(fresh.cloneNode(true));
  });
}

function patchProfileFollow() {
  const profile = state.profile;
  if (!profile || state.view !== "profile") return;
  const button = $("#profile-content .profile-follow");
  if (button) {
    const following = Boolean(profile.followedByViewer);
    button.classList.toggle("is-following", following);
    button.setAttribute("aria-pressed", String(following));
    button.setAttribute("aria-label", t(following ? "following" : "follow"));
    button.querySelector("span")?.replaceChildren(document.createTextNode(t(following ? "following" : "follow")));
    button.querySelector("use")?.setAttribute("href", `/icons.svg#${following ? "check" : "plus"}`);
  }
  const followerCount = $("#profile-content .profile-stats > div:nth-child(2) strong");
  if (followerCount) followerCount.textContent = String(Number(profile.followerCount) || 0);
}

async function createComment(tripId, body, parentCommentId = "") {
  const { comment, commentsCount } = await api(`/api/trips/${encodeURIComponent(tripId)}/comments`, {
    method: "POST", data: { body, parentCommentId }
  });
  if (parentCommentId) {
    state.comments = state.comments.map((root) => root.id === parentCommentId
      ? { ...root, replies: [...(root.replies || []), comment] }
      : root);
  } else state.comments = [...state.comments, comment];
  const count = Number(commentsCount) || state.comments.reduce((total, root) => total + 1 + (root.replies?.length || 0), 0);
  state.commentsCount = count;
  updateCommentCount(tripId, count);
  state.commentsReplyTo = null;
  state.commentsDraft = "";
  renderCommentsDialog();
  const list = $(".comments-list");
  if (list) list.scrollTop = list.scrollHeight;
  toast(t("commentAdded"));
}

function openCreate(selectedRoute = "") {
  showDialog("create-dialog", `
    <form id="create-form" class="create-post-form"><header class="create-post-header"><h2 id="create-dialog-title">New post</h2><button class="button button-primary create-post-submit" type="submit">Share</button></header>
      <div class="create-post-body"><div class="create-post-author"><span class="post-avatar">${avatarContents(displayName() || "Q", auth.user?.user_metadata?.avatar_path || "")}</span><div><strong>${esc(displayName() || localStorage.getItem("qipi:nickname") || "Qipi traveler")}</strong><span>Share a travel moment</span></div></div>
      <div class="create-post-options"><div class="create-post-kind">${icon("clipboard-list")}<select id="post-kind" name="kind" aria-label="Post type"><option value="story">Travel story</option><option value="trip">Trip others can join</option></select></div><button type="button" class="create-post-location-button" data-action="focus-post-location">${icon("map-pin")}<span>Location</span></button></div>
      <label class="visually-hidden" for="trip-notes">Caption</label><textarea id="trip-notes" name="notes" maxlength="500" placeholder="What's on your mind?"></textarea>
      <div class="create-post-media"><div id="trip-image-preview" class="trip-image-preview" hidden></div><label class="create-post-add-media" for="trip-image">${icon("plus")}<span>Add photo</span></label><button type="button" class="create-post-remove-media" data-action="remove-post-photo" aria-label="Remove photo" hidden>${icon("close")}</button><input id="trip-image" type="file" accept="image/jpeg,image/png,image/webp" class="visually-hidden-file" /><p class="create-post-media-hint">${esc(t("imageUploadHint"))}</p></div>
      <div class="create-post-details"><label class="create-post-field" for="post-destination"><span>${icon("map-pin")} Destination</span><input id="post-destination" name="destination" maxlength="120" minlength="2" placeholder="Where did you go?" required value="${esc(label(routeFor(selectedRoute)?.title))}" /></label>
      <input type="hidden" name="hostName" value="${esc(displayName() || localStorage.getItem("qipi:nickname") || "Qipi traveler")}" />
      <div id="post-trip-title" class="create-post-field" hidden><label for="trip-title">Trip title</label><input id="trip-title" name="title" maxlength="80" minlength="5" disabled placeholder="Give your trip a title" /></div></div>
      <fieldset id="trip-only-fields" class="form-grid" disabled hidden><legend>Trip details</legend>
      <div class="field"><label for="trip-date">${esc(t("travelDate"))}</label><input id="trip-date" name="date" type="date" min="${dateToday()}" required /></div>
      <div class="field"><label for="trip-time">${esc(t("departureTime"))}</label><input id="trip-time" name="departureTime" type="time" value="07:00" required /></div>
      <div class="field"><label for="trip-transport">${esc(t("transport"))}</label><select id="trip-transport" name="transport"><option value="motorbike" ${state.preferences.defaultTransport === "motorbike" ? "selected" : ""}>${esc(t("motorbike"))}</option><option value="car" ${state.preferences.defaultTransport === "car" ? "selected" : ""}>${esc(t("car"))}</option><option value="mixed" ${state.preferences.defaultTransport === "mixed" ? "selected" : ""}>${esc(t("mixed"))}</option></select></div>
      <div class="field"><label for="trip-seats">${esc(t("openPlaces"))}</label><input id="trip-seats" name="seats" type="number" min="1" max="12" value="3" required /></div>
      <div class="field span-2"><label for="trip-meeting">${esc(t("meetingAreaLabel"))}</label><input id="trip-meeting" name="meetingArea" minlength="3" maxlength="80" required /><small>${esc(t("meetingAreaHint"))}</small></div>
      <div class="field span-2"><label for="trip-cost">${esc(t("costStyle"))}</label><select id="trip-cost" name="costStyle"><option value="own" ${state.preferences.defaultCostStyle === "own" ? "selected" : ""}>${esc(t("ownCosts"))}</option><option value="shared" ${state.preferences.defaultCostStyle === "shared" ? "selected" : ""}>${esc(t("sharedCosts"))}</option><option value="free" ${state.preferences.defaultCostStyle === "free" ? "selected" : ""}>${esc(t("freeTrip"))}</option></select></div>
    </fieldset>${state.preferences.safetyReminders ? `<div class="note-box settings-safety-note">${esc(t("safetyReminder"))}</div>` : ""}<div class="error-message" role="alert"></div></div></form>`);
}
function openJoin(id) {
  showDialog("join-dialog", `<p class="dialog-kicker">QIPI / ${esc(t("joinTrip"))}</p><h2 id="join-dialog-title">${esc(t("joinTitle"))}</h2><p class="dialog-intro">${esc(t("joinIntro"))}</p><form id="join-form" data-trip-id="${esc(id)}"><div class="field"><label for="join-name">${esc(t("travelerName"))}</label><input id="join-name" name="travelerName" minlength="2" maxlength="40" required value="${esc(displayName() || localStorage.getItem("qipi:nickname") || "")}" /></div><div class="field"><label for="join-message">${esc(t("shortMessage"))}</label><textarea id="join-message" name="message" maxlength="280"></textarea></div><div class="error-message" role="alert"></div><button class="button button-primary form-submit" type="submit">${esc(t("sendRequest"))} ${icon("arrow-up-right")}</button></form>`);
}
async function manageTrip(id) {
  try {
    const result = await api(`/api/trips/${encodeURIComponent(id)}/requests`, { headers: { "x-host-token": state.hostKeys[id] || "" } });
    const panel = $("#requests-panel");
    if (!panel) return;
    panel.innerHTML = `<div class="dialog-section"><h3>${esc(t("requestList"))}</h3>${result.requests.length ? result.requests.map((request) => `<div class="request-row"><strong>${esc(request.travelerName)}</strong> <span class="status-chip ${esc(request.status)}">${esc(request.status)}</span><p>${esc(request.message || "—")}</p>${request.status === "pending" ? `<div class="dialog-actions"><button class="button button-primary" type="button" data-action="decide-request" data-id="${esc(id)}" data-request="${esc(request.id)}" data-decision="approved">${esc(t("approve"))}</button><button class="button button-ghost" type="button" data-action="decide-request" data-id="${esc(id)}" data-request="${esc(request.id)}" data-decision="declined">${esc(t("decline"))}</button></div>` : ""}</div>`).join("") : `<p class="small-copy">${esc(t("noRequests"))}</p>`}</div>`;
  } catch (error) { toast(error.message || t("failed")); }
}

async function openSavedTrips() {
  if (!auth.user) { await openFeedPage(); pendingAction = openSavedTrips; openAuth("signin"); return; }
  await openProfile(auth.user.id, true, "saved");
}
async function loadSavedTrips() {
  const requestId = ++state.savedRequestId;
  state.savedLoading = true;
  state.savedError = false;
  if (state.view === "profile" && state.profileTab === "saved") renderProfileTabPanel();
  try {
    // Fetch only saved IDs. This boundary can use indexed SQL without changing UI.
    const trips = [];
    for (let offset = 0; offset < state.savedTrips.length; offset += 100) {
      const ids = state.savedTrips.slice(offset, offset + 100);
      const result = await api("/api/trips?includeClosed=true&ids=" + encodeURIComponent(ids.join(",")));
      trips.push(...result.trips);
      if (requestId !== state.savedRequestId) return;
    }
    if (requestId !== state.savedRequestId) return;
    state.savedTripRecords = trips;
  } catch (error) {
    if (requestId !== state.savedRequestId) return;
    state.savedError = true;
    toast(error.message || t("failed"));
  } finally {
    if (requestId === state.savedRequestId) {
      state.savedLoading = false;
      if (state.view === "profile" && state.profileTab === "saved") renderProfileTabPanel();
    }
  }
}

function openUpdate(id) {
  showDialog("update-dialog", `<p class="dialog-kicker">QIPI / ${esc(t("addRouteNote"))}</p><h2 id="update-dialog-title">${esc(t("updateTitle"))}</h2><p class="dialog-intro">${esc(t("updateIntro"))}</p><form id="update-form" data-route-id="${esc(id)}"><div class="form-grid"><div class="field"><label for="update-name">${esc(t("yourName"))}</label><input id="update-name" name="nickname" minlength="2" maxlength="40" required value="${esc(displayName() || localStorage.getItem("qipi:nickname") || "")}" /></div><div class="field"><label for="update-date">${esc(t("visitDate"))}</label><input id="update-date" type="date" name="visitedOn" max="${dateToday()}" required /></div><div class="field span-2"><label for="update-condition">${esc(t("condition"))}</label><select id="update-condition" name="condition"><option value="good">${esc(t("good"))}</option><option value="mixed">${esc(t("mixedCondition"))}</option><option value="caution">${esc(t("caution"))}</option></select></div><div class="field span-2"><label for="update-note">${esc(t("routeUpdateNote"))}</label><textarea id="update-note" name="note" minlength="10" maxlength="500" required></textarea></div></div><div class="error-message" role="alert"></div><button class="button button-primary form-submit" type="submit">${esc(t("submitUpdate"))} ${icon("arrow-up-right")}</button></form>`);
}
function openReport(type, id) {
  showDialog("report-dialog", `<p class="dialog-kicker">QIPI / ${esc(t("reportTitle"))}</p><h2 id="report-dialog-title">${esc(t("reportTitle"))}</h2><p class="dialog-intro">${esc(t("reportIntro"))}</p><form id="report-form" data-target-type="${esc(type)}" data-target-id="${esc(id)}"><div class="field"><label for="report-reason">${esc(t("reason"))}</label><select id="report-reason" name="reason"><option value="inaccurate">${esc(t("inaccurate"))}</option><option value="unsafe">${esc(t("unsafe"))}</option><option value="spam">${esc(t("spam"))}</option><option value="other">${esc(t("other"))}</option></select></div><div class="field"><label for="report-details">${esc(t("details"))}</label><textarea id="report-details" name="details" maxlength="500"></textarea></div><div class="error-message" role="alert"></div><button class="button button-primary form-submit" type="submit">${esc(t("sendReport"))} ${icon("arrow-up-right")}</button></form>`);
}
async function shareTrip(id) {
  const url = new URL("/post/" + encodeURIComponent(id), location.origin);
  const trip = [...state.trips, ...state.searchTrips, ...state.savedTripRecords].find((item) => item.id === id);
  await shareLink(url, { title: trip?.title || t("shareTrip"), text: trip?.notes || "", fallbackLabel: t("shareTrip") });
}
async function shareProfile(id) {
  const profile = state.profile?.id === id ? state.profile : null;
  const trip = [...state.trips, ...state.savedTripRecords].find((item) => item.profileId === id);
  const username = profile?.username || (id === usernameFromPath() ? id : profileUsernameForId(id, trip?.hostName));
  const url = new URL("/" + encodeURIComponent(username), location.origin);
  await shareLink(url, { title: profile?.displayName || trip?.hostName || t("shareProfile"), text: t("shareProfile"), fallbackLabel: t("shareProfile") });
}
async function shareLink(url, { title, text = "", fallbackLabel }) {
  const shareData = { title, text, url: url.toString() };
  if (typeof navigator.share === "function") {
    try {
      if (!navigator.canShare || navigator.canShare(shareData)) {
        await navigator.share(shareData);
        return;
      }
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(url.toString());
    toast(t("copied"));
  } catch {
    window.prompt(fallbackLabel, url.toString());
  }
}

// Sign-up and authentication flows.
let pendingAction = null;
let signupOtpPhone = "";
let signupOtpStep = false;
let signupOtpResendTimer = null;
let signupReturnTarget = { view: "feed", dialog: null };
function signupError(message = "") {
  const box = $("#signup-form .error-message");
  if (box) { box.textContent = message; box.classList.toggle("show", Boolean(message)); }
}
function startSignupOtpCooldown() {
  clearInterval(signupOtpResendTimer);
  const button = $("[data-action='signup-resend-otp']");
  if (!button) return;
  const resendAt = Date.now() + 60_000;
  const update = () => {
    const seconds = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
    button.disabled = seconds > 0;
    button.textContent = seconds ? t("resendIn").replace("{seconds}", String(seconds)) : t("resendOtp");
    if (!seconds) { clearInterval(signupOtpResendTimer); signupOtpResendTimer = null; }
  };
  update();
  signupOtpResendTimer = setInterval(update, 1000);
}
function openSignupPage(source = null) {
  if (auth.user) { openSettings(); return; }
  if (state.view !== "signup") {
    signupReturnTarget = {
      view: state.view === "search-results" ? "feed" : state.view,
      dialog: source === "entry" || source === "signin" ? source : null
    };
  }
  closeDialogs();
  document.documentElement.removeAttribute("data-entry-pending");
  document.documentElement.removeAttribute("data-signup-pending");
  saveEntryChoice("account");
  clearInterval(signupOtpResendTimer);
  signupOtpResendTimer = null;
  $("#signup-form").reset();
  signupOtpPhone = "";
  signupOtpStep = false;
  $("#signup-account-fields").disabled = false;
  $("#signup-account-fields").hidden = false;
  $("#signup-otp-step").hidden = true;
  $("#signup-otp").disabled = true;
  $("#signup-submit").textContent = t("sendOtp");
  const resend = $("[data-action='signup-resend-otp']");
  if (resend) { resend.disabled = false; resend.textContent = t("resendOtp"); }
  signupError();
  setPageView("signup");
}
function requireSignIn(action) {
  if (!auth.enabled || auth.user) { action(); return; }
  pendingAction = action;
  openAuth("signin");
}

function openAuth(mode = "signin") {
  if (mode === "signup") { openSignupPage("signin"); return; }
  if (!auth.enabled) {
    showDialog("auth-dialog", `<p class="dialog-kicker">QIPI / ${esc(t("profile"))}</p><h2 id="auth-dialog-title">${esc(t("profile"))}</h2><p class="dialog-intro">${esc(t("authUnavailable"))}</p>`);
    return;
  }
  if (mode === "profile" && auth.user) { openProfile(auth.user.id); return; }
  const recover = mode === "recover";
  const phoneRecover = mode === "phone-recover";
  const reset = mode === "reset";
  const title = t(recover || phoneRecover ? "authHeadingRecover" : reset ? "authHeadingReset" : "authHeadingSignIn");
  const description = recover ? t("authDescriptionRecover") : phoneRecover ? t("phoneRecoveryDescription") : "";
  const passwordField = (showRecoveryLink = false, autocomplete = "current-password") => `
    <div class="field">
      <div class="field-label-row"><label for="auth-password">${esc(t("password"))}</label>${showRecoveryLink ? `<button class="auth-forgot" id="auth-forgot-button" type="button" data-action="auth-mode" data-mode="recover" hidden>${esc(t("forgotPassword"))}</button>` : ""}</div>
      <div class="password-control"><input id="auth-password" name="password" type="password" minlength="8" autocomplete="${autocomplete}" required /><button type="button" class="password-toggle" data-action="toggle-password" data-target="auth-password" aria-controls="auth-password" aria-pressed="false" aria-label="${esc(t("showPassword"))}"><svg class="heroicon" aria-hidden="true"><use href="/icons.svg#eye"></use></svg></button></div>
    </div>`;
  const submitLabel = recover ? t("sendReset") : phoneRecover ? t("verifyPhone") : reset ? t("resetPassword") : t("signIn");
  const recoveryEmail = recover ? state.authRecoveryEmail || "" : "";
  state.authRecoveryEmail = "";
  const form = reset
    ? `<form class="auth-form" id="auth-form" data-mode="reset">${passwordField(false, "new-password")}<div class="error-message" role="alert"></div><button class="button button-primary form-submit" type="submit">${esc(submitLabel)}</button></form>`
    : recover
      ? `<form class="auth-form" id="auth-form" data-mode="recover"><div class="field"><label for="auth-email">${esc(t("email"))}</label><input id="auth-email" name="email" type="email" autocomplete="email" value="${esc(recoveryEmail)}" required /></div><div class="error-message" role="alert"></div><button class="button button-primary form-submit" type="submit">${esc(submitLabel)}</button></form>`
      : phoneRecover
        ? `<form class="auth-form" id="auth-form" data-mode="phone-recover"><p class="dialog-intro">${esc(t("otpSentTo").replace("{phone}", state.phoneRecoveryNumber || ""))}</p><div class="field"><label for="auth-otp">${esc(t("signupOtpLabel"))}</label><input id="auth-otp" name="token" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required /></div><div class="error-message" role="alert"></div><button class="button button-primary form-submit" type="submit">${esc(submitLabel)}</button></form>`
      : `<form class="auth-form" id="auth-form" data-mode="${esc(mode)}"><div class="field"><label for="auth-identifier">${esc(t("emailOrPhone"))}</label><input id="auth-identifier" name="identifier" type="text" autocomplete="username" placeholder="${esc(t("emailOrPhonePlaceholder"))}" required /></div>${passwordField(true, "current-password")}<div class="error-message" role="alert"></div><button class="button button-primary form-submit" type="submit">${esc(submitLabel)}</button></form>`;
  const switcher = reset ? "" : `<div class="auth-switch"><span>${esc(t(recover || phoneRecover ? "haveAccount" : "needAccount"))}</span><button type="button" data-action="auth-mode" data-mode="${recover || phoneRecover ? "signin" : "signup"}">${esc(t(recover || phoneRecover ? "signIn" : "signUp"))}</button></div>`;
  showDialog("auth-dialog", `<div class="auth-brand-lockup"><span class="brand-mark" aria-hidden="true"><span></span><span></span></span><span class="auth-brand-name">Qipi</span></div><h2 id="auth-dialog-title">${esc(title)}</h2>${description ? `<p class="dialog-intro auth-intro">${esc(description)}</p>` : ""}${form}${switcher}`);
}

async function openStartupDeepLink() {
  const query = new URLSearchParams(location.search);
  const pending = state.startupDeepLink;
  state.startupDeepLink = null;
  const postMatch = location.pathname.match(/^\/post\/([^/]+)\/?$/);
  if (pending?.routeId || query.has("route")) {
    const id = pending?.routeId || query.get("route");
    setLink("route", id, { replace: true });
    await openRoute(id, false);
  }
  else if (pending?.tripId || query.has("trip") || postMatch) {
    let id = pending?.tripId || query.get("trip") || postMatch[1];
    try { id = decodeURIComponent(id); } catch {}
    setLink("trip", id, { replace: true });
    await openTrip(id, false);
  }
  else if (profileIdFromLocation()) {
    const profileId = profileIdFromLocation();
    if (!state.profile || (state.profile.id !== profileId && state.profile.username !== profileId)) await openProfile(profileId, false, query.get("tab") || "posts");
  }
}

async function authSuccess() {
  await refreshMe();
  await syncAccountSavedTrips();
  void loadProfileSuggestions();
  renderAccount();
  startChatNotifications();
  renderSettings();
  renderTrips();
  if (state.view === "settings") await safety.loadContactsForSettings();
  const wasEntryPage = state.view === "entry";
  if (wasEntryPage) {
    historyPreserving = true;
    try { await restoreEntryReturnView(); }
    finally { historyPreserving = false; }
    if (state.view === "messages") await openMessages(state.conversationId);
  }
  else if (state.view === "messages") await openMessages(state.conversationId);
  else if (state.view === "explore") await safety.openExploreMap();
  closeDialogs();
  const action = pendingAction;
  pendingAction = null;
  if (action) action();
  else {
    // A shared profile link should resume on that profile without first
    // fetching or painting the feed.
    if (wasEntryPage && entryReturnView === "feed") await loadFeedData();
    await openStartupDeepLink();
  }
}

// Delegated UI actions and form submissions.
document.addEventListener("click", async (eventTarget) => {
  const button = eventTarget.target.closest("[data-action]");
  if (!button) return;
  const { action, id, type, request, decision, mode } = button.dataset;
  if (action.startsWith("safety-")) {
    eventTarget.preventDefault();
    try {
      if (action === "safety-sign-in") openAuth("signin");
      else if (action === "safety-delete-contact") await safety.deleteContact(id);
      else if (action === "safety-checkin") await safety.checkIn(button.dataset.status);
      else if (action === "safety-start-share") await safety.startShare();
      else if (action === "safety-stop-share") await safety.stopShare();
      else if (action === "safety-toggle-live") await safety.toggleLiveLocation();
      else if (action === "safety-copy-link") await safety.copyLink();
      else if (action === "safety-send-in-app") await safety.listShareRecipients();
      else if (action === "safety-send-recipient") await safety.sendShareToConversation(id);
      else if (action === "safety-locate") await safety.currentLocation();
      else if (action === "safety-ai-open") safety.openAi();
      else if (action === "safety-ai-close") safety.closeAi();
      else if (action === "safety-ai-remove-photo") safety.removeAiPhoto();
      else if (action === "safety-ai-prompt") safety.promptAi(button.dataset.prompt || "");
      else if (action === "safety-ai-view-place") safety.viewAiPlace(Number(button.dataset.index));
      else if (action === "safety-choose-destination") await safety.chooseDestination(Number(button.dataset.index));
      else if (action === "safety-select-destination") safety.selectDestination(Number(button.dataset.index));
      else if (action === "safety-select-recent") safety.selectRecentDestination(Number(button.dataset.index));
      else if (action === "safety-clear-recent") safety.clearRecentDestinations();
      else if (action === "safety-clear-destination") safety.clearDestinationSearch();
      else if (action === "safety-current-share") await safety.shareCurrent();
      else if (action === "safety-refresh-live") await safety.updateViewer();
      else if (action === "safety-emergency") safety.emergency();
      else if (action === "safety-open-panel") await safety.openMapPanel(button.dataset.panel);
      else if (action === "safety-close-panel") safety.closeMapPanel();
      else if (action === "safety-emergency-share") await safety.shareEmergency();
      else if (action === "safety-check-in-panel") safety.openMapPanel("checkin");
      else if (action === "safety-open-settings") await fromUserNavigation(() => openSettings());
    } catch (error) { toast(error.message || "Safety action failed"); }
    return;
  }
  if (action === "install-app") { await pwa.install(); return; }
  if (action === "toggle-password") {
    const input = document.getElementById(button.dataset.target);
    if (!input) return;
    const visible = input.type === "password";
    input.type = visible ? "text" : "password";
    button.setAttribute("aria-pressed", String(visible));
    button.innerHTML = `<svg class="heroicon" aria-hidden="true"><use href="/icons.svg#${visible ? "eye-slash" : "eye"}"></use></svg>`;
    button.setAttribute("aria-label", t(visible ? "hidePassword" : "showPassword"));
    input.focus({ preventScroll: true });
    return;
  }
  if (action === "clear-home-search") { clearFeedDraft(); $("#home-search-input")?.blur(); return; }
  if (action === "clear-message-search") {
    const input = $("#message-search");
    if (input) { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); input.blur(); }
    return;
  }
  if (action === "select-recent-search") { submitSearch(button.dataset.query || ""); return; }
  if (action === "explore-destination") { submitSearch(button.dataset.destination || ""); return; }
  if (action === "remove-recent-search") {
    state.recentSearches = state.recentSearches.filter((item) => item !== button.dataset.query);
    saveLocal("qipi:recent-searches", state.recentSearches);
    renderSearchRecents();
    return;
  }
  if (action === "reset-search-filters") { state.searchFilters = { upcoming: false, routeId: "", transport: "" }; syncSearchFilterControls(); renderTrips(); return; }
  if (action === "close-search-results") {
    state.filter = "";
    state.searchFilters = { upcoming: false, routeId: "", transport: "" };
    setSearch("");
    syncSearchFilterControls();
    closeDesktopSearch();
    await goBackOrNavigate("feed");
    return;
  }
  if (action === "open-notifications") {
    if (state.view !== "notifications") state.notificationReturnView = state.view;
    await fromUserNavigation(() => navigateToView("notifications"));
    return;
  }
  if (action === "notifications-back") {
    await goBackOrNavigate(state.notificationReturnView || "feed");
    return;
  }
  if (action === "campaigns-back") {
    await goBackOrNavigate("feed");
    return;
  }
  if (action === "mark-notifications-read") {
    try {
      await api("/api/notifications/read-all", { method: "POST" });
      const readAt = new Date().toISOString();
      state.notifications = state.notifications.map((item) => ({ ...item, readAt: item.readAt || readAt }));
      state.notificationUnreadCount = 0;
      try {
        await api("/api/conversations/read-all", { method: "POST" });
        state.conversations = state.conversations.map((item) => ({ ...item, unreadCount: 0 }));
      } catch { /* Keep unread chat counts when chat storage is unavailable. */ }
      dismissIncomingMessageAlert();
      renderChatNotifications();
    } catch (error) { toast(error.message || t("failed")); }
    return;
  }
  if (action === "dismiss-incoming-notification") { dismissIncomingMessageAlert(); return; }
  if (action === "open-incoming-notification") {
    dismissIncomingMessageAlert();
    await openMessages(id, { useCachedInbox: true });
    return;
  }
  if (action === "open-activity-notification") {
    try {
      await api(`/api/notifications/${encodeURIComponent(id)}`, { method: "PATCH", data: { read: true } });
      const readAt = new Date().toISOString();
      const wasUnread = state.notifications.find((item) => item.id === id && !item.readAt);
      state.notifications = state.notifications.map((item) => item.id === id ? { ...item, readAt } : item);
      if (wasUnread) state.notificationUnreadCount = Math.max(0, state.notificationUnreadCount - 1);
      renderChatNotifications();
      dismissIncomingMessageAlert();
      if (type === "follow") await openProfile(button.dataset.target);
      else if (type === "comment" || type === "comment_reply") await openComments(button.dataset.target);
      else await openTrip(button.dataset.target);
    } catch (error) { toast(error.message || t("failed")); }
    return;
  }
  if (action === "enable-browser-notifications") {
    if (typeof Notification === "undefined") { toast(t("browserAlertsUnavailable")); return; }
    try {
      const permission = await Notification.requestPermission();
      renderChatNotifications();
      toast(t(permission === "granted" ? "browserAlertsEnabled" : "browserAlertsBlocked"));
    } catch { toast(t("browserAlertsUnavailable")); }
    return;
  }
  if (action === "open-notification-conversation") {
    await openMessages(id, { useCachedInbox: true });
    return;
  }
  if (action === "open-message") {
    const begin = async () => {
      try {
        const result = await api("/api/conversations", { method: "POST", data: { targetId: id } });
        await openMessages(result.id);
      } catch (error) { toast(error.message || t("failed")); }
    };
    if (!auth.user) { pendingAction = begin; openAuth("signin"); }
    else await begin();
    return;
  }
  if (action === "open-conversation") { await openMessages(id, { useCachedInbox: true }); return; }
  if (action === "messages-back") { await goBackOrNavigate("messages"); return; }
  if (action === "messages-sign-in") { openAuth("signin"); return; }
  if (action === "retry-messages") { await openMessages(state.conversationId); return; }
  if (action === "entry-guest") {
    button.disabled = true;
    saveEntryChoice("guest");
    historyPreserving = true;
    try {
      await restoreEntryReturnView();
      // Profile deep links have their own data request and loading state.
      if (entryReturnView === "feed") await loadFeedData();
      await openStartupDeepLink();
    } finally { historyPreserving = false; }
    return;
  }
  if (action === "entry-account") { openSignupPage("entry"); return; }
  if (action === "entry-sign-in") { saveEntryChoice("account"); openAuth("signin"); return; }
  if (action === "signup-change-phone") {
    clearInterval(signupOtpResendTimer);
    signupOtpResendTimer = null;
    signupOtpStep = false;
    signupOtpPhone = "";
    $("#signup-account-fields").disabled = false;
    $("#signup-account-fields").hidden = false;
    $("#signup-otp-step").hidden = true;
    $("#signup-otp").disabled = true;
    $("#signup-submit").textContent = t("sendOtp");
    signupError();
    $("#signup-phone").focus();
    return;
  }
  if (action === "signup-resend-otp") {
    const resend = button;
    resend.disabled = true;
    try { await auth.resendPhoneSignup(signupOtpPhone); startSignupOtpCooldown(); toast(t("otpResent")); }
    catch (error) { toast(error.message || t("failed")); }
    finally { if (resend.isConnected && !signupOtpResendTimer) resend.disabled = false; }
    return;
  }
  if (action === "signup-exit") {
    clearInterval(signupOtpResendTimer);
    signupOtpResendTimer = null;
    await goBackOrNavigate(signupReturnTarget.view, () => {
      if (signupReturnTarget.dialog === "signin") openAuth("signin");
    });
    return;
  }
  if (action === "signup-sign-in") { clearInterval(signupOtpResendTimer); signupOtpResendTimer = null; openAuth("signin"); return; }
  if (action === "retry-feed") { await loadFeedData(); return; }
  if (action === "retry-explore") { await openExplorePage(); return; }
  if (action === "retry-trips") { await openTripsPage(); return; }
  if (action === "retry-search") { renderSearchResultsLoading(); await loadSearchResults(); return; }
  if (action === "retry-saved") { await loadSavedTrips(); return; }
  if (action === "profile-tab") { await selectProfileTab(id); return; }
  if (action === "retry-profile") { await openProfile(id); return; }
  if (action === "retry-route") { await openRoute(id); return; }
  if (action === "retry-trip") { await openTrip(id); return; }
  if (action === "edit-profile") { state.profileEditing = true; renderProfileCard(); return; }
  if (action === "cancel-profile-edit") { state.profileEditing = false; renderProfileCard(); return; }
  if (action === "close-dialog") { closeAppDialog(button.closest("dialog")); return; }
  if (action === "focus-post-location") { $("#post-destination")?.focus(); return; }
  if (action === "remove-post-photo") {
    const preview = $("#trip-image-preview");
    if (preview?.dataset.objectUrl) URL.revokeObjectURL(preview.dataset.objectUrl);
    preview?.replaceChildren();
    if (preview) { preview.hidden = true; delete preview.dataset.objectUrl; }
    $("#trip-image").value = "";
    $(".create-post-media")?.classList.remove("has-photo");
    button.hidden = true;
    return;
  }
  if (action === "open-comments") { await openComments(id); return; }
  if (action === "reply-comment") {
    state.commentsDraft = $("#comment-body")?.value || "";
    state.commentsReplyTo = { id: button.dataset.parentId, author: button.dataset.author || t("traveler") };
    renderCommentsDialog();
    $("#comment-body")?.focus();
    return;
  }
  if (action === "cancel-comment-reply") {
    state.commentsDraft = $("#comment-body")?.value || "";
    state.commentsReplyTo = null;
    renderCommentsDialog();
    $("#comment-body")?.focus();
    return;
  }
  if (action === "retry-comments") { await openComments(id); return; }
  if (action === "open-route") openRoute(id);
  if (action === "open-profile") { eventTarget.preventDefault(); await openProfile(id); return; }
  if (action === "profile-back") {
    const returnView = state.profileReturnView || "feed";
    state.profile = null;
    state.profileId = "";
    state.profileUsername = "";
    state.profileRequestId += 1;
    await goBackOrNavigate(returnView);
    return;
  }
  if (action === "open-trip") openTrip(id);
  if (action === "create-trip") requireSignIn(() => openCreate(id || state.filter));
  if (action === "join-trip") requireSignIn(() => openJoin(id));
  if (action === "saved-trips") openSavedTrips();
  if (action === "open-settings") fromUserNavigation(() => openSettings());
  if (action === "open-account-settings") { await fromUserNavigation(() => openAccountSettings()); return; }
  if (action === "account-settings-back") { await goBackOrNavigate("settings"); return; }
  if (action === "back-to-feed") { await openFeedPage(); }
  if (action === "settings-sign-in") openAuth("signin");
  if (action === "account") {
    pendingAction = null;
    if (auth.user) await openProfile(auth.user.id);
    else openAuth("signin");
  }
  if (action === "auth-mode") {
    if (mode === "recover") {
      const identifier = $("#auth-identifier")?.value.trim() || "";
      if (identifier.includes("@")) {
        state.authRecoveryEmail = identifier;
        openAuth("recover");
      } else {
        const phone = normalizePhoneNumber(identifier);
        if (!phone) { setError($("#auth-form"), t("phoneNumberFormat")); return; }
        try {
          state.phoneRecoveryNumber = await auth.requestPhoneOtp(phone, { createUser: false });
          openAuth("phone-recover");
        } catch (error) { setError($("#auth-form"), error.message || t("failed")); }
      }
      return;
    }
    openAuth(mode);
  }
  if (action === "sign-out" || action === "sign-out-all") {
    try { await auth.signOut(action === "sign-out-all" ? "global" : "local"); }
    catch (error) { toast(error.message || t("failed")); return; }
    if (state.messagePoll) clearInterval(state.messagePoll);
    state.messagePoll = null;
    state.messageRequestId++;
    state.conversations = [];
    state.messages = [];
    state.conversationId = "";
    state.savedRequestId++;
    state.savedTripRecords = [];
    state.savedTrips = [...state.guestSavedTrips];
    saveLocal("qipi:saved-trips", state.guestSavedTrips);
    state.profileTab = "posts";
    void loadProfileSuggestions();
    startChatNotifications();
    state.me = null;
    renderAccount();
    renderSettings();
    if (state.view === "account-settings") setPageView("settings");
    renderTrips();
    if (state.view === "profile") renderProfile();
    if (state.view === "messages") renderMessagesSignIn();
    closeDialogs();
  }
  if (action === "toggle-save") {
    if (auth.user && state.guestSavedTrips.length && !await syncAccountSavedTrips()) return;
    state.pendingSaves ||= new Set();
    if (state.pendingSaves.has(id)) return;
    state.pendingSaves.add(id);
    const previousSavedTrips = [...state.savedTrips];
    const wasSaved = state.savedTrips.includes(id);
    state.savedTrips = wasSaved ? state.savedTrips.filter((item) => item !== id) : [...state.savedTrips, id];
    if (!auth.user) {
      state.guestSavedTrips = [...state.savedTrips];
      saveLocal("qipi:saved-trips", state.guestSavedTrips);
    }
    // Update the bookmark immediately; the signed-in change is persisted in the background.
    patchPostControls(id);
    if (state.view === "profile" && state.profileTab === "saved") renderProfileTabPanel();
    const optimisticSavedTrips = [...state.savedTrips];
    if (auth.user) {
      try {
        const result = await api("/api/me/saved", { method: "PUT", data: { tripId: id, saved: !wasSaved } });
        state.savedTrips = result.tripIds || [];
      } catch (error) {
        state.savedTrips = previousSavedTrips;
        toast(error.message || t("failed"));
      } finally {
        state.pendingSaves.delete(id);
      }
    } else state.pendingSaves.delete(id);
    patchPostControls(id);
    if (state.view === "profile" && state.profileTab === "saved" && JSON.stringify(state.savedTrips) !== JSON.stringify(optimisticSavedTrips)) renderProfileTabPanel();
  }
  if (action === "toggle-like") {
    if (state.pendingLikes.has(id)) return;
    const sourceTrip = state.trips.find((trip) => trip.id === id)
      || state.searchTrips.find((trip) => trip.id === id)
      || state.savedTripRecords.find((trip) => trip.id === id)
      || state.profile?.trips.find((trip) => trip.id === id);
    if (!sourceTrip) return;
    const previous = {
      likedByViewer: Boolean(sourceTrip.likedByViewer),
      likesCount: Number(sourceTrip.likesCount) || 0
    };
    const liked = !previous.likedByViewer;
    const optimistic = {
      likedByViewer: liked,
      likesCount: Math.max(0, previous.likesCount + (liked ? 1 : -1))
    };
    const updateTrip = (trip, values) => trip.id === id ? { ...trip, ...values } : trip;
    const updateLikeState = (values) => {
      state.trips = state.trips.map((trip) => updateTrip(trip, values));
      state.searchTrips = state.searchTrips.map((trip) => updateTrip(trip, values));
      state.savedTripRecords = state.savedTripRecords.map((trip) => updateTrip(trip, values));
      if (state.profile) state.profile = { ...state.profile, trips: state.profile.trips.map((trip) => updateTrip(trip, values)) };
    };
    updateLikeState(optimistic);
    state.pendingLikes.add(id);
    patchPostControls(id);
    try {
      const result = await api(`/api/trips/${encodeURIComponent(id)}/like`, { method: "POST", data: { liked } });
      updateLikeState(result);
    } catch (error) {
      updateLikeState(previous);
      toast(error.message || t("failed"));
    } finally {
      state.pendingLikes.delete(id);
      patchPostControls(id);
    }
    return;
  }
  if (action === "toggle-follow") {
    const suggestion = state.profileSuggestions.find((profile) => profile.id === id);
    const isCurrentProfile = state.profile?.id === id;
    if ((!suggestion && !isCurrentProfile) || state.pendingFollows.has(id)) return;
    const following = button.getAttribute("aria-pressed") !== "true";
    const previousSuggestion = suggestion ? { ...suggestion } : null;
    const previousProfile = isCurrentProfile ? { ...state.profile } : null;
    state.pendingFollows.add(id);
    if (suggestion) {
      state.profileSuggestions = state.profileSuggestions.map((profile) => profile.id === id
        ? { ...profile, followedByViewer: following, followerCount: Math.max(0, (Number(profile.followerCount) || 0) + (following ? 1 : -1)) }
        : profile);
    }
    if (isCurrentProfile) {
      state.profile = { ...state.profile, followedByViewer: following, followerCount: Math.max(0, (Number(state.profile.followerCount) || 0) + (following ? 1 : -1)) };
    }
    renderProfileSuggestions();
    if (isCurrentProfile) patchProfileFollow();
    try {
      const result = await api(`/api/profiles/${encodeURIComponent(id)}/follow`, { method: "POST", data: { following } });
      if (state.profile?.id === id) state.profile = { ...state.profile, ...result };
      state.profileSuggestions = state.profileSuggestions.map((profile) => profile.id === id ? { ...profile, ...result } : profile);
    } catch (error) {
      if (previousProfile && state.profile?.id === id) state.profile = previousProfile;
      if (previousSuggestion) state.profileSuggestions = state.profileSuggestions.map((profile) => profile.id === id ? previousSuggestion : profile);
      toast(error.message || t("failed"));
    } finally {
      state.pendingFollows.delete(id);
      renderProfileSuggestions();
      if (state.profile?.id === id) patchProfileFollow();
    }
    return;
  }
  if (action === "manage-trip") manageTrip(id);
  if (action === "open-update") requireSignIn(() => openUpdate(id));
  if (action === "open-report") openReport(type, id);
  if (action === "share-trip") shareTrip(id);
  if (action === "share-profile") shareProfile(id);
  if (action === "show-route-trips") {
    state.filter = id; renderFilter(); renderTrips(); closeDialogs(); setLink(); $("#trips").scrollIntoView({ behavior: "smooth" });
  }
  if (action === "decide-request") {
    try {
      await api(`/api/trips/${encodeURIComponent(id)}/requests/${encodeURIComponent(request)}/decision`, {
        method: "POST", data: { decision }, headers: { "x-host-token": state.hostKeys[id] || "" }
      });
      toast(t("decisionSuccess")); await manageTrip(id); await loadTrips();
    } catch (error) { toast(error.message || t("failed")); }
  }
  if (action === "close-trip") {
    if (!window.confirm(t("confirmClose"))) return;
    try {
      await api(`/api/trips/${encodeURIComponent(id)}/close`, { method: "POST", data: {}, headers: { "x-host-token": state.hostKeys[id] || "" } });
      toast(t("tripClosed")); await refreshMe(); await loadTrips(); await openTrip(id);
    } catch (error) { toast(error.message || t("failed")); }
  }
});

document.addEventListener("keydown", (eventTarget) => {
  if (eventTarget.target.id === "message-input" && eventTarget.key === "Enter" && !eventTarget.shiftKey && !eventTarget.isComposing && window.matchMedia("(min-width: 701px) and (pointer: fine)").matches) {
    eventTarget.preventDefault();
    eventTarget.target.closest("form")?.requestSubmit();
    return;
  }
  if (eventTarget.key !== "Escape") return;
  if (state.view === "notifications") goBackOrNavigate(state.notificationReturnView || "feed");
});

document.addEventListener("change", (eventTarget) => {
  const input = eventTarget.target;
  if (input.id === "post-kind") {
    const tripFields = $("#trip-only-fields");
    const isTrip = input.value === "trip";
    tripFields.hidden = !isTrip;
    tripFields.disabled = !isTrip;
    $("#post-trip-title").hidden = !isTrip;
    $("#trip-title").disabled = !isTrip;
    $("#trip-title").required = isTrip;
    return;
  }
  if (input.id === "trip-image") {
    const file = input.files?.[0];
    const preview = $("#trip-image-preview");
    if (!file || !preview) return;
    if (preview.dataset.objectUrl) URL.revokeObjectURL(preview.dataset.objectUrl);
    const url = URL.createObjectURL(file);
    preview.dataset.objectUrl = url;
    const image = document.createElement("img");
    const spinner = document.createElement("span");
    image.className = "image-preview-photo";
    image.alt = "";
    spinner.className = "image-loading-indicator";
    spinner.setAttribute("aria-hidden", "true");
    image.addEventListener("load", () => { void revealImage(image).finally(() => {
      URL.revokeObjectURL(url);
      if (preview.dataset.objectUrl === url) delete preview.dataset.objectUrl;
    }); }, { once: true });
    image.addEventListener("error", () => {
      URL.revokeObjectURL(url);
      if (preview.dataset.objectUrl !== url) return;
      delete preview.dataset.objectUrl;
      preview.replaceChildren();
      preview.hidden = true;
      $(".create-post-remove-media").hidden = true;
      $(".create-post-media").classList.remove("has-photo");
      setError(input.closest("form"), t("imageUploadError"));
    }, { once: true });
    preview.replaceChildren(image, spinner);
    preview.hidden = false;
    $(".create-post-remove-media").hidden = false;
    $(".create-post-media").classList.add("has-photo");
    image.src = url;
  }
  if (input.id === "profile-avatar-file") {
    const file = input.files?.[0];
    const form = $("#profile-edit-form");
    const uploadLabel = document.querySelector('label[for="profile-avatar-file"]');
    if (!file || !form || !auth.user) return;
    input.disabled = true;
    uploadLabel.textContent = t("uploadingImage");
    uploadLabel.classList.add("is-uploading");
    uploadImage(file, "profile").then(async (path) => {
      await auth.updateAvatar(path);
      await api("/api/me/avatar", { method: "POST", data: { avatarPath: path } });
      if (state.profile?.id === auth.user.id) state.profile = { ...state.profile, avatarPath: path };
      renderAccount();
      const avatar = form.querySelector(".profile-edit-avatar");
      if (avatar) avatar.innerHTML = avatarContents(state.profile?.displayName, path);
      const overviewAvatar = $("#profile-content .profile-avatar-large");
      if (overviewAvatar) overviewAvatar.innerHTML = avatarContents(state.profile?.displayName, path);
      toast(t("profilePhotoSaved"));
    }).catch((error) => setError(form, error.message || t("imageUploadError")))
      .finally(() => {
        input.disabled = false;
        input.value = "";
        uploadLabel.textContent = t("changeProfilePhoto");
        uploadLabel.classList.remove("is-uploading");
      });
  }
  if (input.matches('input[name="travelStyle"]') && input.checked) {
    const form = input.closest("form");
    if (form?.querySelectorAll('input[name="travelStyle"]:checked').length > 3) {
      input.checked = false;
      if (form.id === "signup-form") signupError(t("signupStyleLimit"));
      else setError(form, t("signupStyleLimit"));
    } else if (form?.id === "signup-form") signupError();
  }
});

document.addEventListener("load", (eventTarget) => {
  const image = eventTarget.target;
  if (image instanceof HTMLImageElement && image.dataset.mediaPath) void revealImage(image);
}, true);

document.addEventListener("error", (eventTarget) => {
  const image = eventTarget.target;
  if (!(image instanceof HTMLImageElement) || !image.dataset.mediaPath) return;
  const publicUrl = storagePublicUrl(image.dataset.mediaPath);
  if (!image.dataset.fallbackTried && publicUrl && image.src !== publicUrl) {
    image.dataset.fallbackTried = "true";
    image.src = publicUrl;
    return;
  }
  image.nextElementSibling?.classList.contains("image-loading-indicator") && image.nextElementSibling.remove();
  image.remove(); // Keep the avatar initials or route art visible if both sources fail.
}, true);

document.addEventListener("submit", async (eventTarget) => {
  const form = eventTarget.target;
  if (form.id === "account-password-form" || form.id === "account-email-form") {
    eventTarget.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    const errorBox = form.querySelector(".error-message");
    if (errorBox) { errorBox.textContent = ""; errorBox.classList.remove("show"); }
    if (!auth.user) { setError(form, t("accountSignInAgain")); return; }
    submit.disabled = true;
    try {
      const currentPassword = form.elements.currentPassword.value;
      if (form.id === "account-password-form") {
        const newPassword = form.elements.newPassword.value;
        if (newPassword !== form.elements.confirmPassword.value) throw new Error(t("accountPasswordMismatch"));
        if (currentPassword === newPassword) throw new Error(t("accountPasswordSame"));
        await auth.changePassword(currentPassword, newPassword);
        toast(t("passwordUpdated"));
      } else {
        const email = form.elements.email.value.trim().toLowerCase();
        if (email === auth.user.email?.toLowerCase()) throw new Error(t("accountEmailSame"));
        await auth.changeEmail(currentPassword, email);
        toast(t("accountEmailSent"));
      }
      renderSettings();
      renderAccountSettings();
    } catch (error) { setError(form, error.message || t("failed")); }
    finally { if (submit.isConnected) submit.disabled = false; }
    return;
  }
  if (form.id === "comment-form") {
    eventTarget.preventDefault();
    const submit = form.querySelector("button[type=submit]");
    const body = form.elements.body.value.trim();
    const tripId = form.dataset.tripId;
    const parentCommentId = state.commentsReplyTo?.id || "";
    if (!body) return;
    state.commentsDraft = body;
    submit.disabled = true;
    try {
      if (auth.enabled && !auth.user) {
        pendingAction = async () => {
          await openComments(tripId);
          try { await createComment(tripId, body, parentCommentId); }
          catch (error) { toast(error.message || t("failed")); }
        };
        openAuth("signin");
        return;
      }
      await createComment(tripId, body, parentCommentId);
    } catch (error) {
      const box = form.querySelector(".error-message");
      if (box) { box.textContent = error.message || t("failed"); box.classList.add("show"); }
    } finally {
      if (submit.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.id === "safety-contact-form" || form.id === "safety-destination-form" || form.id === "map-ai-form") {
    eventTarget.preventDefault();
    try {
      if (form.id === "safety-contact-form") await safety.submitContact(form);
      else if (form.id === "safety-destination-form") safety.destination(form);
      else await safety.submitAi(form);
    } catch (error) { toast(error.message || "Could not save contact"); }
    return;
  }
  if (form.id === "profile-edit-form") {
    eventTarget.preventDefault();
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(form));
      const travelStyles = [...form.querySelectorAll('input[name="travelStyle"]:checked')].map((input) => input.value);
      if (travelStyles.length > 3) throw new Error(t("signupStyleLimit"));
      const previousUsername = state.profile?.username || state.me?.profile?.username || "";
      const username = normalizeUsername(values.username);
      if (!isValidUsername(username)) throw new Error(t("usernameHint"));
      const usernameChanged = username !== previousUsername;
      if (usernameChanged) await api("/api/me/username", { method: "PUT", data: { username } });
      try {
        await auth.updateProfile({ displayName: values.displayName.trim(), homeBase: values.homeBase.trim(), travelStyles, bio: values.bio.trim() });
      } catch (error) {
        if (usernameChanged && previousUsername) {
          await api("/api/me/username", { method: "PUT", data: { username: previousUsername } }).catch(() => {});
        }
        throw error;
      }
      await refreshMe();
      const { profile, trips } = await api(`/api/profiles/${encodeURIComponent(auth.user.id)}`);
      state.profile = { ...profile, trips: trips || [] };
      state.profileUsername = profile.username;
      state.profileEditing = false;
      const updateAuthor = (trip) => trip.profileId === profile.id ? { ...trip, hostName: profile.displayName } : trip;
      state.trips = state.trips.map(updateAuthor);
      state.searchTrips = state.searchTrips.map(updateAuthor);
      state.savedTripRecords = state.savedTripRecords.map(updateAuthor);
      const updateCommentAuthor = (comment) => ({
        ...comment,
        ...(comment.userId === profile.id || comment.username === previousUsername ? { displayName: profile.displayName, username: profile.username } : {}),
        replies: comment.replies?.map(updateCommentAuthor)
      });
      state.comments = state.comments.map(updateCommentAuthor);
      if (state.commentsTripId) renderCommentsDialog();
      document.querySelectorAll(".trip-card[data-trip-id]").forEach((card) => {
        const trip = [...state.trips, ...state.searchTrips, ...state.savedTripRecords, ...(trips || [])].find((item) => item.id === card.dataset.tripId);
        if (trip?.profileId === profile.id) {
          const name = card.querySelector(".post-byline strong");
          if (name) name.textContent = profile.displayName;
        }
      });
      renderAccount();
      renderProfileCard();
      setLink("profile", state.profileUsername);
      toast(t("profileSaved"));
    } catch (error) {
      const serverMessage = error.message || "";
      const message = serverMessage === "That username is already in use" ? t("usernameTaken")
        : serverMessage === "That username is reserved" ? t("usernameReserved")
          : serverMessage.startsWith("Use 3–64 letters") ? t("usernameHint")
            : serverMessage || t("profileSaveError");
      setError(form, message);
    }
    finally { if (submit.isConnected) submit.disabled = false; }
    return;
  }
  if (form.id === "message-form") {
    eventTarget.preventDefault();
    if (!auth.user || !state.conversationId) return;
    const input = form.elements.body;
    const submittedDraft = input.value;
    const messageBody = input.value.trim();
    if (!messageBody) return;
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
      const result = await api(`/api/messages/${encodeURIComponent(state.conversationId)}`, { method: "POST", data: { body: messageBody } });
      const draft = input.value === submittedDraft ? "" : input.value;
      state.messages.push(result.message);
      updateConversationPreview(result.message);
      renderConversation();
      const nextInput = $("#message-input");
      if (nextInput && draft) { nextInput.value = draft; nextInput.focus({ preventScroll: true }); }
    } catch (error) { toast(error.message || t("failed")); }
    finally { if (submit.isConnected) submit.disabled = false; }
    return;
  }
  if (form.id === "signup-form") {
    eventTarget.preventDefault();
    const submit = $("#signup-submit");
    if (signupOtpStep) {
      const otp = $("#signup-otp");
      if (!otp.checkValidity()) { otp.reportValidity(); otp.focus(); return; }
      submit.disabled = true;
      try {
        await auth.verifyPhoneSignup(signupOtpPhone, otp.value);
        clearInterval(signupOtpResendTimer);
        signupOtpResendTimer = null;
        await authSuccess();
        setPageView("feed");
        toast(t("accountCreated"));
      } catch (error) { signupError(error.message || t("failed")); }
      finally { submit.disabled = false; }
      return;
    }
    const accountFields = $("#signup-account-fields");
    const requiredInputs = [...accountFields.querySelectorAll("input[required]")];
    const invalidInput = requiredInputs.find((input) => !input.checkValidity());
    if (invalidInput) { invalidInput.reportValidity(); invalidInput.focus(); return; }
    const phone = normalizePhoneNumber($("#signup-phone").value);
    if (!phone) { signupError(t("phoneNumberFormat")); $("#signup-phone").focus(); return; }
    submit.disabled = true;
    const values = Object.fromEntries(new FormData(form));
    try {
      const result = await auth.signUpWithPhone({ phone, password: values.password, displayName: values.displayName.trim() });
      if (result.signedIn) {
        await authSuccess();
        setPageView("feed");
        toast(t("accountCreated"));
      } else {
        signupOtpPhone = result.phone;
        signupOtpStep = true;
        accountFields.disabled = true;
        accountFields.hidden = true;
        $("#signup-otp-step").hidden = false;
        $("#signup-otp").disabled = false;
        $("#signup-otp").value = "";
        $("#signup-otp-destination").textContent = t("otpSentTo").replace("{phone}", result.phone);
        submit.textContent = t("verifyPhone");
        signupError();
        startSignupOtpCooldown();
        $("#signup-otp").focus();
      }
    } catch (error) { signupError(error.message || t("failed")); }
    finally { submit.disabled = false; }
    return;
  }
  if (form.id === "auth-form") {
    eventTarget.preventDefault();
    const submit = form.querySelector("button[type=submit]");
    const originalLabel = submit.innerHTML;
    submit.disabled = true;
    form.setAttribute("aria-busy", "true");
    if (form.dataset.mode === "signin") submit.innerHTML = `<span class="button-spinner" aria-hidden="true"></span><span role="status">${esc(t("signingIn"))}</span>`;
    const values = Object.fromEntries(new FormData(form));
    try {
      if (form.dataset.mode === "signin") {
        if (!values.identifier.includes("@") && !normalizePhoneNumber(values.identifier)) throw new Error(t("phoneNumberFormat"));
        await auth.signIn(values);
        await authSuccess();
      } else if (form.dataset.mode === "recover") {
        await auth.recover(values.email);
        form.insertAdjacentHTML("beforeend", `<p class="auth-status">${esc(t("resetSent"))}</p>`);
      } else if (form.dataset.mode === "phone-recover") {
        if (!form.elements.token.checkValidity()) { form.elements.token.reportValidity(); return; }
        await auth.verifyPhoneOtp(state.phoneRecoveryNumber, values.token);
        openAuth("reset");
      } else if (form.dataset.mode === "reset") {
        await auth.updatePassword(values.password);
        toast(t("passwordUpdated"));
        await authSuccess();
      }
    } catch (error) { setError(form, error.message || t("failed")); }
    finally { submit.disabled = false; submit.innerHTML = originalLabel; form.removeAttribute("aria-busy"); }
    return;
  }
  if (!["create-form", "join-form", "update-form", "report-form"].includes(form.id)) return;
  eventTarget.preventDefault();
  const submit = form.querySelector("button[type=submit]");
  submit.disabled = true;
  const originalSubmit = submit.innerHTML;
  const hasImage = form.id === "create-form" && Boolean(form.querySelector("#trip-image")?.files?.[0]);
  if (hasImage) {
    form.setAttribute("aria-busy", "true");
    submit.innerHTML = `<span class="button-spinner" aria-hidden="true"></span><span role="status">${esc(t("uploadingImage"))}</span>`;
  }
  const values = Object.fromEntries(new FormData(form));
  try {
    if (form.id === "create-form") {
      if (values.kind === "story") values.title = (values.notes?.trim().split(/\n/)[0].trim().slice(0, 80) || `At ${values.destination}`).slice(0, 80);
      if (values.kind === "story" && values.title.length < 5) values.title = `Visit ${values.destination}`.slice(0, 80);
      const image = form.querySelector("#trip-image")?.files?.[0];
      if (image) values.mediaPath = await uploadImage(image, "trips");
      const { trip, ownerToken } = await api("/api/trips", { method: "POST", data: values });
      if (ownerToken) { state.hostKeys[trip.id] = ownerToken; saveLocal("qipi:host-keys", state.hostKeys); }
      localStorage.setItem("qipi:nickname", values.hostName);
      toast(t("saveSuccess")); await refreshMe(); await loadTrips(); await openTrip(trip.id);
    }
    if (form.id === "join-form") {
      const id = form.dataset.tripId;
      const { request, requestToken } = await api(`/api/trips/${encodeURIComponent(id)}/requests`, { method: "POST", data: values });
      if (requestToken) { state.requestKeys[id] = { id: request.id, token: requestToken }; saveLocal("qipi:request-keys", state.requestKeys); }
      localStorage.setItem("qipi:nickname", values.travelerName);
      toast(t("requestSuccess")); await refreshMe(); patchPostJoinAction(id); await openTrip(id);
    }
    if (form.id === "update-form") {
      await api(`/api/routes/${encodeURIComponent(form.dataset.routeId)}/updates`, { method: "POST", data: values });
      localStorage.setItem("qipi:nickname", values.nickname);
      closeDialogs(); toast(t("updateSuccess"));
    }
    if (form.id === "report-form") {
      await api("/api/reports", { method: "POST", data: { ...values, targetType: form.dataset.targetType, targetId: form.dataset.targetId } });
      closeDialogs(); toast(t("reportSuccess"));
    }
  } catch (error) { setError(form, error.message || t("failed")); }
  finally { submit.disabled = false; submit.innerHTML = originalSubmit; form.removeAttribute("aria-busy"); }
});

enhanceSelects();
bindSearchEvents();
// The first outside tap dismisses an open search without activating what is underneath.
let suppressOutsideSearchClick = false;
document.addEventListener("pointerdown", (event) => {
  const active = document.activeElement;
  const searchRoot = active?.id === "home-search-input" ? "#home-search"
    : active?.id === "safety-destination" ? ".map-search-wrap"
      : active?.id === "message-search" ? ".message-search-field" : "";
  if (!searchRoot || event.target.closest?.(searchRoot)) return;
  suppressOutsideSearchClick = true;
  event.preventDefault();
  event.stopImmediatePropagation();
  active.blur();
  setTimeout(() => { suppressOutsideSearchClick = false; }, 500);
}, true);
document.addEventListener("click", (event) => {
  if (!suppressOutsideSearchClick) return;
  suppressOutsideSearchClick = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
let messageSearchTimer = null;
let messageSearchRequestId = 0;
let usernameCheckTimer = null;
let usernameCheckController = null;
let usernameCheckId = 0;
function checkUsernameInput(input) {
  const status = $("#profile-edit-username-status");
  if (!status) return;
  const showStatus = (kind = "", label = "") => {
    status.className = `profile-username-status${kind ? ` is-${kind}` : ""}`;
    status.setAttribute("aria-label", label);
    status.title = label;
    status.innerHTML = kind === "checking" ? '<span class="profile-username-spinner" aria-hidden="true"></span>' : kind ? icon(kind === "available" ? "check" : "close") : "";
  };
  clearTimeout(usernameCheckTimer);
  usernameCheckController?.abort();
  const checkId = ++usernameCheckId;
  const username = normalizeUsername(input.value);
  input.setCustomValidity("");
  showStatus();
  if (!username || username === state.profile?.username) return;
  if (!isValidUsername(username)) {
    showStatus("unavailable", t("usernameHint"));
    input.setCustomValidity(t("usernameHint"));
    return;
  }
  showStatus("checking", t("usernameChecking"));
  usernameCheckTimer = setTimeout(async () => {
    const controller = new AbortController();
    usernameCheckController = controller;
    try {
      const result = await api(`/api/me/username/availability?username=${encodeURIComponent(username)}`, { signal: controller.signal });
      if (checkId !== usernameCheckId || !input.isConnected || normalizeUsername(input.value) !== username) return;
      const key = result.reason === "reserved" ? "usernameReserved" : result.available ? "usernameAvailable" : "usernameTaken";
      showStatus(result.available ? "available" : "unavailable", t(key));
      input.setCustomValidity(result.available ? "" : t(key));
    } catch (error) {
      if (controller.signal.aborted || checkId !== usernameCheckId) return;
      showStatus("unavailable", t("usernameCheckUnavailable"));
    }
  }, 300);
}
document.addEventListener("input", (eventTarget) => {
  const input = eventTarget.target;
  if (input.id === "profile-edit-username") { checkUsernameInput(input); return; }
  if (input.id === "auth-identifier") {
    const recovery = $("#auth-forgot-button");
    if (recovery) {
      const value = input.value.trim();
      recovery.hidden = !value.includes("@") && !normalizePhoneNumber(value);
    }
    return;
  }
  if (input.id !== "message-search") return;
  const clearButton = $(".message-search-clear");
  if (clearButton) clearButton.hidden = !input.value;
  const query = input.value.trim();
  state.messageSearch = query;
  state.messagePeople = [];
  state.messageHistoryMatches = [];
  state.messageSearchLoading = query.length >= 2;
  const requestId = ++messageSearchRequestId;
  clearTimeout(messageSearchTimer);
  renderMessageSidebarList();
  if (query.length < 2) return;
  messageSearchTimer = setTimeout(async () => {
    const encoded = encodeURIComponent(query);
    const [people, history] = await Promise.allSettled([
      api(`/api/profiles/search?q=${encoded}`),
      api(`/api/conversations/search?q=${encoded}`)
    ]);
    if (requestId !== messageSearchRequestId || state.view !== "messages" || state.messageSearch.trim() !== query) return;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    state.messagePeople = people.status === "fulfilled"
      ? (people.value.profiles || []).filter((profile) => uuid.test(profile.id) && profile.id !== auth.user?.id)
      : [];
    state.messageHistoryMatches = history.status === "fulfilled" ? (history.value.messages || []) : [];
    state.messageSearchLoading = false;
    renderMessageSidebarList();
  }, 280);
});
let previousHomeSearchScroll = window.scrollY;
window.addEventListener("scroll", () => {
  const homeSearch = $("#home-search");
  const currentScroll = window.scrollY;
  const direction = currentScroll - previousHomeSearchScroll;
  previousHomeSearchScroll = currentScroll;
  if (!homeSearch || state.view !== "feed") return;
  if (currentScroll <= 1) {
    homeSearch.classList.remove("is-hidden");
    return;
  }
  if (homeSearch.contains(document.activeElement)) {
    homeSearch.classList.remove("is-hidden");
    return;
  }
  if (Math.abs(direction) < 2) return;
  homeSearch.classList.toggle("is-hidden", direction > 0);
}, { passive: true });

const feedRefreshIndicator = $("#feed-refresh-indicator");
const feedRefreshLabel = $("#feed-refresh-label");
const feedPullThreshold = 76;
let feedPullGesture = null;
let feedPullRefreshing = false;
let feedPullHideTimer = null;

function hideFeedRefreshIndicator({ animate = true } = {}) {
  if (!feedRefreshIndicator) return;
  clearTimeout(feedPullHideTimer);
  feedRefreshIndicator.classList.remove("is-active", "is-ready", "is-refreshing");
  feedRefreshIndicator.setAttribute("aria-busy", "false");
  feedRefreshIndicator.style.setProperty("--pull-offset", "0px");
  const hide = () => { if (!feedPullRefreshing) feedRefreshIndicator.hidden = true; };
  if (animate) feedPullHideTimer = setTimeout(hide, 220);
  else hide();
}

function updateFeedRefreshIndicator(distance) {
  if (!feedRefreshIndicator) return;
  const ready = distance >= feedPullThreshold;
  feedRefreshIndicator.hidden = false;
  feedRefreshIndicator.classList.add("is-active");
  feedRefreshIndicator.classList.toggle("is-ready", ready);
  feedRefreshIndicator.style.setProperty("--pull-offset", `${Math.min(distance * 0.48, 44)}px`);
  feedRefreshLabel.textContent = t(ready ? "releaseToRefresh" : "pullToRefresh");
}

async function finishFeedPull() {
  const shouldRefresh = Boolean(feedPullGesture?.active && feedPullGesture.distance >= feedPullThreshold && !state.feedRequestActive && state.view === "feed");
  feedPullGesture = null;
  if (!shouldRefresh) {
    if (!feedPullRefreshing) hideFeedRefreshIndicator();
    return;
  }
  feedPullRefreshing = true;
  clearTimeout(feedPullHideTimer);
  feedRefreshIndicator.classList.remove("is-ready");
  feedRefreshIndicator.classList.add("is-active", "is-refreshing");
  feedRefreshIndicator.setAttribute("aria-busy", "true");
  feedRefreshIndicator.style.setProperty("--pull-offset", "44px");
  feedRefreshLabel.textContent = t("refreshingFeed");
  try { await loadFeedData({ preserveContent: true }); }
  finally {
    feedPullRefreshing = false;
    hideFeedRefreshIndicator();
  }
}

window.addEventListener("touchstart", (eventTarget) => {
  if (!window.matchMedia("(max-width: 700px)").matches || state.view !== "feed" || window.scrollY > 1 || state.feedRequestActive || feedPullRefreshing || eventTarget.touches.length !== 1) return;
  const target = eventTarget.target instanceof Element ? eventTarget.target : null;
  if (target?.closest("input, textarea, select, [contenteditable='true'], iframe, .home-search")) return;
  const touch = eventTarget.touches[0];
  feedPullGesture = { startX: touch.clientX, startY: touch.clientY, distance: 0, active: false };
}, { passive: true });

window.addEventListener("touchmove", (eventTarget) => {
  const gesture = feedPullGesture;
  if (!gesture || eventTarget.touches.length !== 1) return;
  const touch = eventTarget.touches[0];
  const deltaX = touch.clientX - gesture.startX;
  const deltaY = touch.clientY - gesture.startY;
  if (Math.abs(deltaX) > Math.max(10, deltaY * 0.9) || window.scrollY > 1 || state.view !== "feed") {
    feedPullGesture = null;
    if (!feedPullRefreshing) hideFeedRefreshIndicator({ animate: false });
    return;
  }
  if (deltaY <= 0) {
    gesture.active = false;
    gesture.distance = 0;
    if (!feedPullRefreshing) hideFeedRefreshIndicator({ animate: false });
    return;
  }
  if (deltaY < 8) return;
  gesture.active = true;
  gesture.distance = deltaY;
  if (eventTarget.cancelable) eventTarget.preventDefault();
  updateFeedRefreshIndicator(deltaY);
}, { passive: false });

window.addEventListener("touchend", () => { if (feedPullGesture) void finishFeedPull(); }, { passive: true });
window.addEventListener("touchcancel", () => {
  feedPullGesture = null;
  if (!feedPullRefreshing) hideFeedRefreshIndicator();
}, { passive: true });
window.addEventListener("resize", () => {
  document.documentElement.classList.toggle("qipi-map-fullscreen", state.view === "explore" && window.matchMedia("(max-width: 700px)").matches);
});
$("#search-upcoming-only").addEventListener("change", (eventTarget) => { state.searchFilters.upcoming = eventTarget.target.checked; syncSearchFilterControls(); renderTrips(); });
$("#search-transport-filter").addEventListener("change", (eventTarget) => { state.searchFilters.transport = eventTarget.target.value; syncSearchFilterControls(); renderTrips(); });
$("#settings-language").addEventListener("change", (eventTarget) => {
  state.lang = ["en", "km", "zh"].includes(eventTarget.target.value) ? eventTarget.target.value : "en";
  localStorage.setItem("qipi:language", state.lang);
  applyLanguage();
});
$("#settings-theme").addEventListener("change", (eventTarget) => {
  state.theme = window.qipiTheme.setPreference(eventTarget.target.value);
});
$("#settings-transport").addEventListener("change", (eventTarget) => {
  state.preferences.defaultTransport = ["motorbike", "car", "mixed"].includes(eventTarget.target.value) ? eventTarget.target.value : "motorbike";
  saveLocal("qipi:preferences", state.preferences);
});
$("#settings-cost-style").addEventListener("change", (eventTarget) => {
  state.preferences.defaultCostStyle = ["own", "shared", "free"].includes(eventTarget.target.value) ? eventTarget.target.value : "own";
  saveLocal("qipi:preferences", state.preferences);
});
$("#settings-safety-reminders").addEventListener("change", (eventTarget) => {
  state.preferences.safetyReminders = eventTarget.target.checked;
  saveLocal("qipi:preferences", state.preferences);
});
document.querySelectorAll("a[data-page-view]").forEach((anchor) => anchor.addEventListener("click", (eventTarget) => {
  if (eventTarget.button !== 0 || eventTarget.metaKey || eventTarget.ctrlKey || eventTarget.shiftKey || eventTarget.altKey) return;
  eventTarget.preventDefault();
  fromUserNavigation(() => navigateToView(anchor.dataset.pageView));
}));
document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (eventTarget) => {
    if (eventTarget.target === dialog) {
      closeAppDialog(dialog);
    }
  });
  dialog.addEventListener("cancel", (eventTarget) => {
    if (!isLocationBackedDialog(dialog)) return;
    if (canGoBack()) {
      eventTarget.preventDefault();
      history.back();
    } else {
      queueMicrotask(() => { if (!dialog.open) setLink(); });
    }
  });
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && auth.user) refreshChatNotifications();
});

// Load the app state before routing to the requested screen.
async function initialize() {
  const currentPath = location.pathname.replace(/\/+$/, "") || "/";
  const ownProfileRoute = currentPath === "/profile";
  const signupRoute = currentPath === "/signup" || location.hash === "#signup";
  const startupQuery = new URLSearchParams(location.search);
  const startupProfileId = profileIdFromLocation() || (ownProfileRoute ? auth.user?.id || "" : "");
  const messageRoute = currentPath.match(/^\/messages(?:\/([0-9a-f-]{36}))?$/i);
  state.conversationId = messageRoute?.[1] || "";
  const postPath = currentPath.match(/^\/post\/([^/]+)$/);
  state.startupDeepLink = {
    routeId: startupQuery.get("route") || "",
    tripId: startupQuery.get("trip") || (postPath ? decodeURIComponent(postPath[1]) : "")
  };
  const hasStartupProfile = Boolean(startupProfileId && !signupRoute && !auth.recovery);
  state.profileId = hasStartupProfile ? startupProfileId : "";
  state.profileUsername = hasStartupProfile ? usernameFromPath() || startupProfileId : "";
  entryReturnView = hasStartupProfile || ownProfileRoute ? "profile" : viewFromLocation(Boolean(startupProfileId));
  if (ownProfileRoute && !auth.user && entryChoice()) {
    entryReturnView = "feed";
    history.replaceState(history.state, "", pageUrl("feed"));
  } else if (ownProfileRoute && !auth.user) {
    history.replaceState(history.state, "", pageUrl("entry"));
  }
  if (entryReturnView === "search-results") {
    state.search = (startupQuery.get("q") || "").trim().toLocaleLowerCase();
  }
  const legacyHash = ["#feed", "#routes", "#trips", "#saved", "#settings", "#search", "#entry", "#signup", "#profile"].includes(location.hash);
  if (currentPath === "/index.html" || (currentPath === "/" && legacyHash)) {
    history.replaceState(history.state, "", pageUrl(entryReturnView));
  }
  const showEntryImmediately = !signupRoute && !auth.session && !auth.recovery && !entryChoice();
  const publicSafetyShare = entryReturnView === "safety-live";
  if (showEntryImmediately && !publicSafetyShare) {
    document.documentElement.dataset.entryPending = "true";
  }
  if ((!showEntryImmediately || publicSafetyShare) && !signupRoute) {
    if (hasStartupProfile) {
      state.profileId = startupProfileId;
      setPageView("profile", { preserveUrl: true });
      renderProfileLoading();
    } else {
      setPageView(entryReturnView, { preserveUrl: true });
      if (entryReturnView === "feed") renderFeedLoading();
      else if (entryReturnView === "trips") renderTripListLoading("#trip-list", 2);
      else if (entryReturnView === "search-results") renderSearchResultsLoading();
      else if (entryReturnView === "campaigns") renderCampaignsLoading();
      else if (entryReturnView === "saved") renderTripListLoading("#trip-list", 2);
    }
  }
  try {
    await auth.initialize();
    // The messages route uses the verified auth user and chat APIs directly.
    // Loading the user's trip/request summary here added two unrelated requests
    // before the inbox could start, so fetch it only on pages that need it.
    if (auth.user && entryReturnView !== "messages") await refreshMe();
    if (auth.user) await syncAccountSavedTrips();
  } catch (error) { toast(error.message || t("failed")); }
  renderAccount();
  void loadProfileSuggestions();
  if (state.view === "settings" || (signupRoute && auth.user)) {
    renderSettings();
    if (state.view === "settings" && auth.user) void safety.loadContactsForSettings();
  }
  if (auth.user) {
    saveEntryChoice("account");
    document.documentElement.removeAttribute("data-entry-pending");
  } else if (!signupRoute && !auth.recovery && !entryChoice() && !publicSafetyShare) {
    setPageView("entry", { preserveUrl: true });
  } else {
    document.documentElement.removeAttribute("data-entry-pending");
  }
  if (ownProfileRoute && !auth.user && entryChoice()) {
    entryReturnView = "feed";
    setPageView("feed");
  }
  if (signupRoute && !auth.user) openSignupPage();
  else {
    document.documentElement.removeAttribute("data-signup-pending");
    if (signupRoute && auth.user) {
      replacePage("settings");
      setPageView("settings", { preserveUrl: true });
    }
  }
  historyPreserving = true;
  try {
    if (state.view !== "entry" && !signupRoute) {
      if (hasStartupProfile) {
        if (ownProfileRoute) await openProfile(startupProfileId, false, startupQuery.get("tab") || "posts");
      } else if (entryReturnView === "saved") await openSavedTrips();
      else if (entryReturnView === "messages" && auth.user) await openMessages(state.conversationId);
      else if (entryReturnView === "safety-live") await safety.openLive();
      else if (entryReturnView === "explore") await openExplorePage();
      else if (entryReturnView === "campaigns") await openCampaignsPage();
      else if (["feed", "trips", "search-results"].includes(entryReturnView)) {
        await loadFeedData();
        if (entryReturnView === "search-results") await loadSearchResults({ loadPosts: false });
      }
    }
    if (state.view !== "entry") await openStartupDeepLink();
  } finally { historyPreserving = false; }
  if (auth.recovery) openAuth("reset");
  startChatNotifications();
}
initialize();
