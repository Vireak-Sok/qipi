import { esc } from "./js/core.js";
import { todayInCambodia } from "./js/shared.js";

const $ = (selector) => document.querySelector(selector);
let token = sessionStorage.getItem("qipi:admin-token") || "";
let session = sessionStorage.getItem("qipi:admin-session") || "";
let adminUsername = sessionStorage.getItem("qipi:admin-username") || "";
let dashboard = null;
let section = "overview";
let editingCampaignId = "";
let selectedCampaignId = "";
let selectedParticipants = [];
let toastTimer;
const titles = { overview: "Overview", posts: "Posts", comments: "Comments", people: "People", reports: "Reports", updates: "Route notes", requests: "Join requests", campaigns: "Campaigns", quiz: "Question bank", audit: "Action log" };
const descriptions = {
  overview: "A live view of public content and moderation work.", posts: "Review public stories and trips. Hidden posts disappear from the client app.",
  comments: "Moderate comments and replies on posts.", people: "View members and pause account activity when needed.",
  reports: "Review reports submitted by the community.", updates: "Approve or reject submitted route notes.",
  requests: "Read trip join request status. Hosts decide who joins their trips.",
  campaigns: "Schedule quiz campaigns, track participation, and export entries. More campaign types can be added later.",
  quiz: "Create questions and mark them ready before adding them to a quiz campaign.",
  audit: "Recent admin changes. Entries are kept for the latest 500 actions."
};
function toast(message, error = false) {
  const node = $("#toast");
  node.textContent = message;
  node.style.background = error ? "#9b3437" : "#173d3d";
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 4000);
}
async function call(path, method = "GET", data) {
  const response = await fetch(path, {
    method, cache: "no-store",
    headers: { ...(session ? { "x-admin-session": session } : token ? { "x-admin-token": token } : {}), ...(data ? { "content-type": "application/json" } : {}) },
    body: data ? JSON.stringify(data) : undefined
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "The request failed");
  return result;
}
function date(value) { return value ? new Date(value).toLocaleString() : ""; }
function badge(value) {
  const text = String(value ?? "");
  const tone = /hidden|suspended|rejected|archived/i.test(text) ? "danger" : /pending|draft/i.test(text) ? "warning" : "";
  return `<span class="badge ${tone}">${esc(text)}</span>`;
}
function row(title, detail, status, actions = "", search = "") {
  return `<article class="row" data-search="${esc(`${title} ${detail} ${status} ${search}`.toLowerCase())}" data-status="${esc(String(status).toLowerCase())}"><div class="row-main"><div class="row-title">${esc(title)}</div><div class="row-detail">${esc(detail)}</div></div><div class="row-actions">${badge(status)}${actions}</div></article>`;
}
const action = (label, type, id, value) => `<button type="button" data-action="${esc(type)}" data-id="${esc(id)}" data-value="${esc(value)}">${esc(label)}</button>`;
function renderOverview() {
  const s = dashboard.summary;
  const stats = [["Visible posts", s.posts], ["Members", s.members], ["Comments", s.comments], ["Pending reports", s.pendingReports], ["Route notes to review", s.pendingRouteNotes], ["Join requests", s.joinRequests], ["Hidden posts", s.hiddenPosts], ["Post views", s.eventCounts.trip_viewed || 0]];
  return `<div class="stats">${stats.map(([name, count]) => `<div class="stat card"><strong>${Number(count).toLocaleString()}</strong><span>${esc(name)}</span></div>`).join("")}</div><div class="overview-grid"><section class="panel card"><h2>Needs attention</h2>${[["Pending reports", s.pendingReports, "reports"], ["Route notes", s.pendingRouteNotes, "updates"], ["Quiz drafts", dashboard.quizQuestions.filter((item) => item.status === "draft").length, "quiz"], ["Quiz campaigns", dashboard.campaigns.length, "campaigns"]].map(([name, count, target]) => `<button class="quick-link" data-jump="${target}">${name}<strong>${count} →</strong></button>`).join("")}</section><section class="panel card"><h2>What this site manages</h2><p class="row-detail">Public posts, comments, member access, route notes and community reports are connected to the same data as Qipi. Private chats, trusted contacts and live locations are deliberately excluded.</p><p class="row-detail">Quiz campaigns accept one answer per member each Cambodia day. Participation goals and export are available; prizes and winner draws are not part of this release.</p></section></div>`;
}
function renderRows() {
  let rows = [];
  if (section === "posts") rows = dashboard.posts.map((item) => row(item.title || "Untitled post", `${item.hostName || "Traveler"} · ${item.kind || "trip"} · ${item.destination || "No destination"} · ${date(item.createdAt)}`, item.hidden ? "hidden" : "visible", `<a href="/post/${esc(item.id)}" target="_blank" rel="noopener">Open</a>${action(item.hidden ? "Restore" : "Hide", "post", item.id, String(!item.hidden))}`, item.notes || ""));
  if (section === "comments") rows = dashboard.comments.map((item) => row(item.body, `${item.displayName || "Traveler"} · ${item.parentCommentId ? "Reply" : "Comment"} · ${date(item.createdAt)}`, item.hidden ? "hidden" : "visible", `<a href="/post/${esc(item.tripId)}" target="_blank" rel="noopener">Post</a>${action(item.hidden ? "Restore" : "Hide", "comment", item.id, String(!item.hidden))}`));
  if (section === "people") rows = dashboard.people.map((item) => row(item.displayName, item.username ? `@${item.username}` : item.id, item.isDemo ? "demo" : item.suspended ? "suspended" : "active", `${item.username ? `<a href="/${esc(item.username)}" target="_blank" rel="noopener">Profile</a>` : ""}${item.isDemo ? "" : action(item.suspended ? "Restore access" : "Suspend", "person", item.id, String(!item.suspended))}`));
  if (section === "reports") rows = dashboard.reports.map((item) => row(`${item.reason} · ${item.targetType}`, `${item.details || "No details"} · ${item.targetId} · ${date(item.createdAt)}`, item.status, action(item.status === "pending" ? "Resolve" : "Reopen", "report", item.id, item.status === "pending" ? "resolved" : "pending")));
  if (section === "updates") rows = dashboard.updates.map((item) => row(`${item.nickname} · ${item.routeId}`, `${item.note} · ${item.condition} · ${item.visitedOn}`, item.status, `${action("Approve", "update", item.id, "approved")}${action("Reject", "update", item.id, "rejected")}${item.status !== "pending" ? action("Reopen", "update", item.id, "pending") : ""}`));
  if (section === "requests") rows = dashboard.joinRequests.map((item) => row(item.nickname, `Post ${item.tripId} · ${date(item.createdAt)}`, item.status, `<a href="/post/${esc(item.tripId)}" target="_blank" rel="noopener">Open post</a>`));
  if (section === "campaigns") rows = dashboard.campaigns.map((item) => row(item.title, `${item.type === "quiz" ? "Daily quiz" : item.type} · ${item.startDate} to ${item.endDate} · ${item.participantsCount} people · ${item.attemptsCount} entries · ${item.qualifiedCount} reached goal`, item.phase, `${item.status === "draft" ? `${action("Edit", "edit-campaign", item.id, "")}${action("Publish", "campaign-status", item.id, "published")}` : ""}${item.status === "published" ? action("Archive", "campaign-status", item.id, "archived") : ""}${action("Participants", "campaign-participants", item.id, "")}${action("Export CSV", "campaign-export", item.id, "")}`));
  if (section === "quiz") rows = dashboard.quizQuestions.map((item) => row(item.question, `${item.answers.map((answer, index) => `${index === item.correctIndex ? "✓ " : ""}${answer}`).join(" · ")} · ${date(item.createdAt)}`, item.status, `${item.status !== "draft" ? action("Draft", "quiz", item.id, "draft") : ""}${item.status !== "published" ? action("Mark ready", "quiz", item.id, "published") : ""}${item.status !== "archived" ? action("Archive", "quiz", item.id, "archived") : ""}`));
  if (section === "audit") rows = dashboard.audit.map((item) => row(item.action, `${item.actor} · ${item.targetId} · ${date(item.at)}`, "recorded"));
  return `<div class="table-card card" id="row-list">${rows.length ? rows.join("") : `<div class="empty">Nothing here yet.</div>`}</div>`;
}
function quizForm() { return `<form id="quiz-form" class="quiz-form card"><h2>Add a quiz question</h2><p>Mark a question ready to make it available when creating a campaign.</p><label for="question">Question</label><input id="question" name="question" required minlength="10" maxlength="300" placeholder="Which sign means…?" /><label>Answers · choose the correct one</label>${[0, 1, 2, 3].map((index) => `<div class="answer-line"><input type="radio" name="correct" value="${index}" ${index === 0 ? "checked" : ""} aria-label="Answer ${index + 1} is correct" /><input name="answer${index}" required maxlength="120" placeholder="Answer ${index + 1}" /></div>`).join("")}<button class="primary" type="submit">Save draft</button></form>`; }
function campaignForm() {
  const campaign = dashboard.campaigns.find((item) => item.id === editingCampaignId);
  const ready = dashboard.quizQuestions.filter((item) => item.status === "published");
  const today = todayInCambodia();
  return `<form id="campaign-form" class="quiz-form card"><h2>${campaign ? "Edit quiz campaign" : "Create quiz campaign"}</h2><p>One question is shown each day in Cambodia. Questions rotate in the selected order.</p><input type="hidden" name="campaignId" value="${esc(campaign?.id || "")}" /><div class="form-two"><label>Title<input name="title" required minlength="5" maxlength="100" value="${esc(campaign?.title || "")}" placeholder="Road safety week" /></label><label>Participation goal (days)<input name="minParticipationDays" required type="number" min="1" max="365" value="${campaign?.settings?.minParticipationDays || 1}" /></label></div><label>Description<textarea name="description" maxlength="500" rows="3" placeholder="What should travelers learn?">${esc(campaign?.description || "")}</textarea></label><div class="form-two"><label>Starts<input name="startDate" required type="date" min="${today}" value="${esc(campaign?.startDate || today)}" /></label><label>Ends<input name="endDate" required type="date" min="${today}" value="${esc(campaign?.endDate || today)}" /></label></div><fieldset class="question-picker"><legend>Ready questions (${ready.length})</legend>${ready.length ? ready.map((item) => `<label><input type="checkbox" name="questionIds" value="${esc(item.id)}" ${campaign?.settings?.questionIds?.includes(item.id) ? "checked" : ""} /><span>${esc(item.question)}</span></label>`).join("") : `<p>No ready questions yet. Add and mark questions ready in the Question bank.</p>`}</fieldset><div class="form-actions"><button class="primary" type="submit" ${ready.length ? "" : "disabled"}>${campaign ? "Save changes" : "Save draft"}</button>${campaign ? `<button type="button" data-action="cancel-campaign-edit">Cancel</button>` : ""}</div></form>`;
}
function participantsPanel() {
  if (!selectedCampaignId) return "";
  const campaign = dashboard.campaigns.find((item) => item.id === selectedCampaignId);
  if (!campaign) return "";
  return `<section class="panel card participant-panel"><h2>Participants · ${esc(campaign.title)}</h2><p class="row-detail">${selectedParticipants.length} entries · The participation goal is ${campaign.settings.minParticipationDays} day${campaign.settings.minParticipationDays === 1 ? "" : "s"}.</p>${selectedParticipants.length ? selectedParticipants.map((item) => row(item.displayName, `${item.username ? `@${item.username} · ` : ""}${item.date} · ${item.question}`, item.correct ? "correct" : "incorrect")).join("") : `<div class="empty">No one has answered this campaign yet.</div>`}</section>`;
}
function applyFilters() {
  const query = $("#list-search").value.trim().toLowerCase();
  const status = $("#list-filter").value;
  document.querySelectorAll("#row-list .row").forEach((item) => { item.hidden = Boolean((query && !item.dataset.search.includes(query)) || (status && item.dataset.status !== status)); });
}
function render() {
  $("#page-title").textContent = titles[section];
  $("#section-description").textContent = descriptions[section];
  document.querySelectorAll("#admin-nav button").forEach((button) => button.classList.toggle("active", button.dataset.section === (section === "quiz" ? "campaigns" : section)));
  const previousQuery = $("#list-search").value;
  const campaignTabs = ["campaigns", "quiz"].includes(section) ? `<nav class="campaign-tabs" aria-label="Campaign tools"><button type="button" data-jump="campaigns" class="${section === "campaigns" ? "active" : ""}">Campaigns</button><button type="button" data-jump="quiz" class="${section === "quiz" ? "active" : ""}">Question bank</button></nav>` : "";
  $("#section-content").innerHTML = section === "overview" ? renderOverview() : `${campaignTabs}${section === "quiz" ? quizForm() : ""}${section === "campaigns" ? campaignForm() : ""}${renderRows()}${section === "campaigns" ? participantsPanel() : ""}`;
  $("#list-search").hidden = section === "overview";
  $("#list-filter").hidden = section === "overview";
  $("#list-search").value = previousQuery;
  const options = section === "posts" || section === "comments" ? ["visible", "hidden"] : section === "people" ? ["active", "suspended", "demo"] : section === "reports" ? ["pending", "resolved"] : section === "updates" ? ["pending", "approved", "rejected"] : section === "quiz" ? ["draft", "published", "archived"] : section === "campaigns" ? ["draft", "upcoming", "active", "ended", "archived"] : section === "requests" ? ["pending", "approved", "rejected"] : [];
  $("#list-filter").innerHTML = `<option value="">All statuses</option>${options.map((item) => `<option value="${item}">${item}</option>`).join("")}`;
  $("#list-filter").hidden = section === "overview" || !options.length;
  applyFilters();
}
async function refresh() {
  dashboard = await call("/api/admin/dashboard");
  $("#admin-gate").hidden = true;
  $("#admin-dashboard").hidden = false;
  $("#admin-nav").hidden = false;
  $("#refresh").hidden = false;
  $("#admin-lock").hidden = false;
  $("#admin-identity").textContent = session ? adminUsername : "Private token";
  $("#sync-time").textContent = `Updated ${new Date().toLocaleTimeString()}`;
  render();
}
function gateError(error) { $("#gate-error").textContent = error.message; $("#gate-error").hidden = false; }
$("#admin-form").addEventListener("submit", async (event) => {
  event.preventDefault(); $("#gate-error").hidden = true;
  try {
    const result = await call("/api/admin/login", "POST", { username: $("#admin-username").value, password: $("#admin-password").value });
    session = result.session;
    adminUsername = result.username;
    token = "";
    sessionStorage.removeItem("qipi:admin-token");
    sessionStorage.setItem("qipi:admin-session", session);
    sessionStorage.setItem("qipi:admin-username", adminUsername);
    $("#admin-password").value = "";
    await refresh();
  } catch (error) { gateError(error); }
});
$("#token-form").addEventListener("submit", async (event) => {
  event.preventDefault(); $("#gate-error").hidden = true;
  session = ""; sessionStorage.removeItem("qipi:admin-session");
  token = $("#admin-token").value.trim();
  try { await refresh(); sessionStorage.setItem("qipi:admin-token", token); $("#admin-token").value = ""; }
  catch (error) { token = ""; gateError(error); }
});
$("#admin-nav").addEventListener("click", (event) => { const button = event.target.closest("[data-section]"); if (!button) return; section = button.dataset.section; $("#list-search").value = ""; render(); });
$("#list-search").addEventListener("input", applyFilters);
$("#list-filter").addEventListener("change", applyFilters);
$("#refresh").addEventListener("click", () => refresh().then(() => toast("Dashboard updated")).catch((error) => toast(error.message, true)));
$("#admin-lock").addEventListener("click", () => { token = ""; session = ""; sessionStorage.removeItem("qipi:admin-token"); sessionStorage.removeItem("qipi:admin-session"); sessionStorage.removeItem("qipi:admin-username"); dashboard = null; $("#admin-gate").hidden = false; $("#admin-dashboard").hidden = true; $("#admin-nav").hidden = true; $("#refresh").hidden = true; $("#admin-lock").hidden = true; $("#admin-identity").textContent = ""; $("#sync-time").textContent = ""; $("#page-title").textContent = "Qipi Admin"; });
document.addEventListener("click", async (event) => {
  const jump = event.target.closest("[data-jump]"); if (jump) { section = jump.dataset.jump; $("#list-search").value = ""; render(); return; }
  const button = event.target.closest("[data-action]"); if (!button) return;
  const { action: type, id, value } = button.dataset;
  if (type === "edit-campaign") { editingCampaignId = id; render(); $("#campaign-form")?.scrollIntoView({ block: "start" }); return; }
  if (type === "cancel-campaign-edit") { editingCampaignId = ""; render(); return; }
  if (type === "campaign-participants") {
    button.disabled = true;
    try { selectedParticipants = (await call(`/api/admin/campaigns/${id}/participants`)).participants; selectedCampaignId = id; render(); $(".participant-panel")?.scrollIntoView({ block: "start" }); }
    catch (error) { toast(error.message, true); button.disabled = false; }
    return;
  }
  if (type === "campaign-export") {
    button.disabled = true;
    try {
      const response = await fetch(`/api/admin/campaigns/${id}/participants.csv`, { cache: "no-store", headers: session ? { "x-admin-session": session } : { "x-admin-token": token } });
      if (!response.ok) throw new Error("Could not export participants");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a"); link.href = url; link.download = `qipi-campaign-${id}-participants.csv`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      toast("CSV downloaded");
    } catch (error) { toast(error.message, true); }
    finally { button.disabled = false; }
    return;
  }
  if (type === "campaign-status") {
    if (value === "archived" && !confirm("Archive this campaign? Travelers will no longer see it.")) return;
    button.disabled = true;
    try { await call(`/api/admin/campaigns/${id}/status`, "POST", { status: value }); await refresh(); toast(value === "published" ? "Campaign published" : "Campaign archived"); }
    catch (error) { toast(error.message, true); button.disabled = false; }
    return;
  }
  if (type === "person" && value === "true" && !confirm("Suspend this member's access to Qipi?")) return;
  if (type === "post" && value === "true" && !confirm("Hide this post from Qipi?")) return;
  button.disabled = true;
  try {
    const paths = { post: [`posts/${id}/visibility`, { hidden: value === "true" }], comment: [`comments/${id}/visibility`, { hidden: value === "true" }], person: [`people/${id}/status`, { suspended: value === "true" }], report: [`reports/${id}/status`, { status: value }], update: [`updates/${id}/status`, { status: value }], quiz: [`quiz/questions/${id}/status`, { status: value }] };
    const [path, data] = paths[type];
    await call(`/api/admin/${path}`, "POST", data); await refresh(); toast("Change saved");
  } catch (error) { toast(error.message, true); button.disabled = false; }
});
document.addEventListener("submit", async (event) => {
  if (event.target.id === "campaign-form") {
    event.preventDefault();
    const form = event.target; const values = new FormData(form);
    const submit = form.querySelector("button[type=submit]"); submit.disabled = true;
    const campaignId = String(values.get("campaignId") || "");
    const input = { type: "quiz", title: values.get("title"), description: values.get("description"), startDate: values.get("startDate"), endDate: values.get("endDate"), minParticipationDays: Number(values.get("minParticipationDays")), questionIds: values.getAll("questionIds") };
    try { await call(campaignId ? `/api/admin/campaigns/${campaignId}` : "/api/admin/campaigns", campaignId ? "PATCH" : "POST", input); editingCampaignId = ""; await refresh(); toast(campaignId ? "Campaign updated" : "Campaign draft saved"); }
    catch (error) { toast(error.message, true); submit.disabled = false; }
    return;
  }
  if (event.target.id !== "quiz-form") return;
  event.preventDefault();
  const form = event.target; const values = new FormData(form);
  const submit = form.querySelector("button[type=submit]"); submit.disabled = true;
  try { await call("/api/admin/quiz/questions", "POST", { question: values.get("question"), answers: [0, 1, 2, 3].map((index) => values.get(`answer${index}`)), correctIndex: Number(values.get("correct")) }); await refresh(); toast("Quiz draft saved"); }
  catch (error) { toast(error.message, true); submit.disabled = false; }
});
if (session || token) refresh().catch((error) => {
  session = ""; token = "";
  sessionStorage.removeItem("qipi:admin-session");
  sessionStorage.removeItem("qipi:admin-username");
  sessionStorage.removeItem("qipi:admin-token");
  gateError(error);
});
