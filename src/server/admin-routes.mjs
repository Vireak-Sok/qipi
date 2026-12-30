import { randomUUID } from "node:crypto";
import { HttpError, body, createResponder } from "./http.mjs";
import { admin } from "./security.mjs";
import { publicTrip, findTrip } from "./trips.mjs";
import { createAdminSession, verifyAdminPassword, verifyAdminSession } from "./admin-credentials.mjs";
import { text, optionalText, dateField } from "./validation.mjs";
import { todayInCambodia } from "../../public/js/shared.js";
import { campaignDuration, campaignPhase } from "./campaigns.mjs";

const loginAttempts = new Map();

function recordAudit(data, actor, action, targetId) {
  data.adminAudit ||= [];
  data.adminAudit.unshift({ id: randomUUID(), actor, action, targetId, at: new Date().toISOString() });
  data.adminAudit.length = Math.min(data.adminAudit.length, 500);
}

function eventCounts(events) {
  return events.reduce((counts, event) => {
    counts[event.type] = (counts[event.type] || 0) + 1;
    return counts;
  }, {});
}

function campaignAdminSummary(campaign, data) {
  const daysByUser = new Map();
  for (const item of data.campaignParticipations || []) {
    if (item.campaignId !== campaign.id) continue;
    if (!daysByUser.has(item.userId)) daysByUser.set(item.userId, new Set());
    daysByUser.get(item.userId).add(item.date);
  }
  return {
    participantsCount: daysByUser.size,
    attemptsCount: [...daysByUser.values()].reduce((total, days) => total + days.size, 0),
    qualifiedCount: [...daysByUser.values()].filter((days) => days.size >= (campaign.settings?.minParticipationDays || 1)).length
  };
}

function dashboard(data) {
  const profilesById = new Map([...(data.profiles || []), ...(data.demoUsers || []).map((profile) => ({ ...profile, isDemo: true }))].map((profile) => [profile.id, profile]));
  for (const trip of data.trips) if (trip.hostUserId && !profilesById.has(trip.hostUserId)) {
    profilesById.set(trip.hostUserId, { id: trip.hostUserId, displayName: trip.hostName });
  }
  for (const comment of data.comments || []) if (comment.userId && !profilesById.has(comment.userId)) {
    profilesById.set(comment.userId, { id: comment.userId, displayName: comment.displayName, username: comment.username });
  }
  const profiles = [...profilesById.values()];
  return {
    summary: {
      posts: data.trips.filter((trip) => !trip.hidden).length,
      hiddenPosts: data.trips.filter((trip) => trip.hidden).length,
      members: profiles.filter((profile) => !profile.isDemo).length,
      comments: (data.comments || []).filter((comment) => !comment.hidden).length,
      pendingReports: data.reports.filter((item) => item.status === "pending").length,
      pendingRouteNotes: data.routeUpdates.filter((item) => item.status === "pending").length,
      joinRequests: data.joinRequests.length,
      eventCounts: eventCounts(data.events)
    },
    posts: [...data.trips].reverse().map((trip) => ({ ...publicTrip(trip, data), hidden: Boolean(trip.hidden), hostUserId: trip.hostUserId || "" })),
    comments: [...(data.comments || [])].reverse().map((comment) => ({
      id: comment.id, tripId: comment.tripId, parentCommentId: comment.parentCommentId || "",
      displayName: comment.displayName, body: comment.body, createdAt: comment.createdAt,
      hidden: Boolean(comment.hidden)
    })),
    people: profiles.map((profile) => ({
      id: profile.id, username: profile.username || "", displayName: profile.displayName || "Traveler",
      isDemo: Boolean(profile.isDemo), suspended: (data.accountFlags || []).some((flag) => flag.userId === profile.id && flag.suspended)
    })),
    reports: [...data.reports].reverse(),
    updates: [...data.routeUpdates].reverse(),
    joinRequests: [...data.joinRequests].reverse().map((request) => ({
      id: request.id, tripId: request.tripId, status: request.status, createdAt: request.createdAt,
      nickname: request.nickname || request.displayName || "Traveler"
    })),
    quizQuestions: [...(data.quizQuestions || [])],
    campaigns: [...(data.campaigns || [])].reverse().map((campaign) => ({
      ...campaign, phase: campaignPhase(campaign),
      ...campaignAdminSummary(campaign, data)
    })),
    audit: (data.adminAudit || []).slice(0, 100)
  };
}

function campaignFields(input, data) {
  if (input.type !== "quiz") throw new HttpError(400, "Only quiz campaigns are available now");
  const title = text(input.title, "title", 5, 100);
  const description = optionalText(input.description, "description", 500);
  const startDate = dateField(input.startDate, "startDate", { future: true });
  const endDate = dateField(input.endDate, "endDate");
  const duration = campaignDuration(startDate, endDate);
  if (duration < 1 || duration > 365) throw new HttpError(400, "Campaign must run for 1–365 days");
  const questionIds = Array.isArray(input.questionIds) ? input.questionIds : [];
  if (questionIds.length < 1 || questionIds.length > 30 || new Set(questionIds).size !== questionIds.length ||
      questionIds.some((id) => typeof id !== "string" || !(data.quizQuestions || []).some((question) => question.id === id && question.status === "published"))) {
    throw new HttpError(400, "Choose 1–30 ready quiz questions");
  }
  const minParticipationDays = Number(input.minParticipationDays);
  if (!Number.isInteger(minParticipationDays) || minParticipationDays < 1 || minParticipationDays > duration) {
    throw new HttpError(400, "Participation goal must fit within the campaign dates");
  }
  return { type: "quiz", title, description, startDate, endDate, settings: { questionIds, minParticipationDays } };
}

function participantRows(campaign, data) {
  const profiles = new Map((data.profiles || []).map((item) => [item.id, item]));
  const questions = new Map((data.quizQuestions || []).map((item) => [item.id, item]));
  return (data.campaignParticipations || []).filter((item) => item.campaignId === campaign.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((item) => ({
      id: item.id, userId: item.userId, username: profiles.get(item.userId)?.username || "",
      displayName: profiles.get(item.userId)?.displayName || "Traveler", date: item.date,
      question: questions.get(item.questionId)?.question || "Question unavailable",
      answerIndex: item.answerIndex, correct: Boolean(item.correct), createdAt: item.createdAt
    }));
}

function csvValue(value) {
  let valueText = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(valueText)) valueText = `'${valueText}`;
  return `"${valueText.replaceAll('"', '""')}"`;
}

async function identifyAdmin({ req, userFor, adminToken, config }) {
  if (req.headers["x-admin-session"]) {
    const username = verifyAdminSession(req.headers["x-admin-session"], config);
    if (!username) throw new HttpError(401, "Admin session expired. Sign in again");
    return username;
  }
  if (req.headers["x-admin-token"]) {
    admin(req, adminToken);
    return "private token";
  }
  const ids = Array.isArray(config.adminUserIds) ? config.adminUserIds : [];
  if (!ids.length) throw new HttpError(503, "Admin access is not configured");
  const user = await userFor(req, { required: true });
  if (!ids.includes(user.id)) throw new HttpError(403, "This account is not an administrator");
  return user.id;
}

const idPattern = "([0-9a-f-]{36})";
const matchAction = (path, resource) => new RegExp(`^/api/admin/${resource}/${idPattern}/(visibility|status)$`, "i").exec(path);

export async function handleAdminRoutes(context) {
  const { req, res, path, method, store, adminToken, config, userFor } = context;
  if (!path.startsWith("/api/admin/")) return false;
  const respond = createResponder(res);
  if (path === "/api/admin/login" && method === "POST") {
    if (!config.adminUsername || !config.adminPasswordHash) throw new HttpError(503, "Admin username and password are not configured");
    const key = (typeof req.headers["x-real-ip"] === "string" && req.headers["x-real-ip"]) || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const recent = (loginAttempts.get(key) || []).filter((time) => now - time < 15 * 60_000);
    if (recent.length >= 5) throw new HttpError(429, "Too many sign-in attempts. Try again later");
    const input = await body(req);
    const username = String(input.username || "").trim();
    const password = input.password;
    const passwordMatches = verifyAdminPassword(password, config.adminPasswordHash);
    if (username !== config.adminUsername || !passwordMatches) {
      recent.push(now);
      if (loginAttempts.size > 1000) loginAttempts.clear();
      loginAttempts.set(key, recent);
      throw new HttpError(401, "Incorrect admin username or password");
    }
    loginAttempts.delete(key);
    return respond(200, { session: createAdminSession(username, config), username });
  }
  const actor = await identifyAdmin({ req, userFor, adminToken, config });
  const data = method === "GET" ? await store.read() : null;

  if (path === "/api/admin/session" && method === "GET") return respond(200, { actor, mode: actor === "private token" ? "token" : "account" });
  if (path === "/api/admin/dashboard" && method === "GET") return respond(200, dashboard(data));
  if (path === "/api/admin/overview" && method === "GET") return respond(200, {
    reports: data.reports.filter((item) => item.status === "pending"),
    updates: data.routeUpdates.filter((item) => item.status === "pending"),
    trips: data.trips.filter((item) => !item.hidden).map((trip) => publicTrip(trip, data)),
    eventCounts: eventCounts(data.events)
  });

  if (path === "/api/admin/campaigns" && method === "POST") {
    const input = await body(req);
    const campaign = await store.mutate((current) => {
      const fields = campaignFields(input, current);
      const record = { id: randomUUID(), ...fields, status: "draft", createdAt: new Date().toISOString() };
      current.campaigns ||= [];
      current.campaigns.push(record);
      recordAudit(current, actor, "Create quiz campaign draft", record.id);
      return record;
    });
    return respond(201, { campaign });
  }

  let campaignMatch = /^\/api\/admin\/campaigns\/([0-9a-f-]{36})$/i.exec(path);
  if (campaignMatch && method === "PATCH") {
    const input = await body(req);
    const campaign = await store.mutate((current) => {
      const record = (current.campaigns || []).find((item) => item.id === campaignMatch[1]);
      if (!record) throw new HttpError(404, "Campaign not found");
      if (record.status !== "draft") throw new HttpError(409, "Only draft campaigns can be edited");
      Object.assign(record, campaignFields(input, current));
      recordAudit(current, actor, "Edit quiz campaign draft", record.id);
      return record;
    });
    return respond(200, { campaign });
  }
  campaignMatch = /^\/api\/admin\/campaigns\/([0-9a-f-]{36})\/status$/i.exec(path);
  if (campaignMatch && method === "POST") {
    const input = await body(req);
    if (!["published", "archived"].includes(input.status)) throw new HttpError(400, "Invalid campaign status");
    await store.mutate((current) => {
      const campaign = (current.campaigns || []).find((item) => item.id === campaignMatch[1]);
      if (!campaign) throw new HttpError(404, "Campaign not found");
      if (input.status === "published") {
        if (campaign.status !== "draft" || campaign.endDate < todayInCambodia()) throw new HttpError(409, "This draft cannot be published");
        campaignFields({ ...campaign, questionIds: campaign.settings.questionIds, minParticipationDays: campaign.settings.minParticipationDays }, current);
        campaign.publishedAt = new Date().toISOString();
      } else if (campaign.status !== "published") throw new HttpError(409, "Only published campaigns can be archived");
      campaign.status = input.status;
      recordAudit(current, actor, `Set campaign ${input.status}`, campaign.id);
    });
    return respond(200, { ok: true });
  }
  campaignMatch = /^\/api\/admin\/campaigns\/([0-9a-f-]{36})\/participants(?:\.csv)?$/i.exec(path);
  if (campaignMatch && method === "GET") {
    const campaign = (data.campaigns || []).find((item) => item.id === campaignMatch[1]);
    if (!campaign) throw new HttpError(404, "Campaign not found");
    const participants = participantRows(campaign, data);
    if (path.endsWith(".csv")) {
      const fields = ["userId", "username", "displayName", "date", "question", "answerIndex", "correct", "createdAt"];
      const csv = [fields.join(","), ...participants.map((item) => fields.map((field) => csvValue(item[field])).join(","))].join("\r\n") + "\r\n";
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
        "content-disposition": `attachment; filename="qipi-campaign-${campaign.id}-participants.csv"`,
        "x-content-type-options": "nosniff"
      });
      res.end(csv);
      return true;
    }
    return respond(200, { participants });
  }

  let match = matchAction(path, "posts");
  if (match && method === "POST") {
    const input = await body(req);
    if (typeof input.hidden !== "boolean") throw new HttpError(400, "hidden must be true or false");
    await store.mutate((current) => {
      const trip = findTrip(current, match[1], { includeHidden: true });
      trip.hidden = input.hidden;
      recordAudit(current, actor, input.hidden ? "Hide post" : "Restore post", trip.id);
    });
    return respond(200, { ok: true });
  }
  match = matchAction(path, "comments");
  if (match && method === "POST") {
    const input = await body(req);
    if (typeof input.hidden !== "boolean") throw new HttpError(400, "hidden must be true or false");
    await store.mutate((current) => {
      const comment = (current.comments || []).find((item) => item.id === match[1]);
      if (!comment) throw new HttpError(404, "Comment not found");
      comment.hidden = input.hidden;
      recordAudit(current, actor, input.hidden ? "Hide comment" : "Restore comment", comment.id);
    });
    return respond(200, { ok: true });
  }
  match = matchAction(path, "people");
  if (match && method === "POST") {
    const input = await body(req);
    if (typeof input.suspended !== "boolean") throw new HttpError(400, "suspended must be true or false");
    if (match[1] === actor || (config.adminUserIds || []).includes(match[1])) throw new HttpError(403, "An administrator cannot be suspended here");
    await store.mutate((current) => {
      if (!(current.profiles || []).some((item) => item.id === match[1]) &&
          !current.trips.some((item) => item.hostUserId === match[1]) &&
          !(current.comments || []).some((item) => item.userId === match[1])) throw new HttpError(404, "Member not found");
      current.accountFlags ||= [];
      const flag = current.accountFlags.find((item) => item.userId === match[1]);
      if (flag) flag.suspended = input.suspended;
      else current.accountFlags.push({ userId: match[1], suspended: input.suspended });
      recordAudit(current, actor, input.suspended ? "Suspend account" : "Restore account", match[1]);
    });
    return respond(200, { ok: true });
  }
  match = matchAction(path, "reports");
  if (match && method === "POST") {
    const input = await body(req);
    if (!["pending", "resolved"].includes(input.status)) throw new HttpError(400, "Invalid report status");
    await store.mutate((current) => {
      const report = current.reports.find((item) => item.id === match[1]);
      if (!report) throw new HttpError(404, "Report not found");
      report.status = input.status;
      recordAudit(current, actor, `${input.status === "resolved" ? "Resolve" : "Reopen"} report`, report.id);
    });
    return respond(200, { ok: true });
  }
  match = matchAction(path, "updates");
  if (match && method === "POST") {
    const input = await body(req);
    if (!["pending", "approved", "rejected"].includes(input.status)) throw new HttpError(400, "Invalid route note status");
    await store.mutate((current) => {
      const update = current.routeUpdates.find((item) => item.id === match[1]);
      if (!update) throw new HttpError(404, "Route note not found");
      update.status = input.status;
      recordAudit(current, actor, `Set route note ${input.status}`, update.id);
    });
    return respond(200, { ok: true });
  }
  // Keep the original moderation API available for existing clients and tests.
  match = new RegExp(`^/api/admin/reports/${idPattern}/resolve$`, "i").exec(path);
  if (match && method === "POST") {
    await store.mutate((current) => {
      const report = current.reports.find((item) => item.id === match[1]);
      if (!report) throw new HttpError(404, "Report not found");
      report.status = "resolved";
      recordAudit(current, actor, "Resolve report", report.id);
    });
    return respond(200, { ok: true });
  }
  match = new RegExp(`^/api/admin/updates/${idPattern}/decision$`, "i").exec(path);
  if (match && method === "POST") {
    const input = await body(req);
    if (!["approved", "rejected"].includes(input.decision)) throw new HttpError(400, "Invalid decision");
    await store.mutate((current) => {
      const update = current.routeUpdates.find((item) => item.id === match[1]);
      if (!update) throw new HttpError(404, "Route note not found");
      update.status = input.decision;
      recordAudit(current, actor, `Set route note ${input.decision}`, update.id);
    });
    return respond(200, { ok: true });
  }
  match = new RegExp(`^/api/admin/trips/${idPattern}/hide$`, "i").exec(path);
  if (match && method === "POST") {
    await store.mutate((current) => {
      const trip = findTrip(current, match[1], { includeHidden: true });
      trip.hidden = true;
      recordAudit(current, actor, "Hide post", trip.id);
    });
    return respond(200, { ok: true });
  }

  if (path === "/api/admin/quiz/questions" && method === "POST") {
    const input = await body(req);
    const question = String(input.question || "").trim();
    const answers = Array.isArray(input.answers) ? input.answers.map((answer) => String(answer || "").trim()) : [];
    const correctIndex = Number(input.correctIndex);
    if (question.length < 10 || question.length > 300 || answers.length !== 4 || answers.some((answer) => !answer || answer.length > 120) || !Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
      throw new HttpError(400, "Enter a question, four answers, and the correct answer");
    }
    const record = { id: randomUUID(), question, answers, correctIndex, status: "draft", createdAt: new Date().toISOString() };
    await store.mutate((current) => { current.quizQuestions ||= []; current.quizQuestions.push(record); recordAudit(current, actor, "Create quiz draft", record.id); });
    return respond(201, { question: record });
  }
  match = matchAction(path, "quiz/questions");
  if (match && method === "POST") {
    const input = await body(req);
    if (!["draft", "published", "archived"].includes(input.status)) throw new HttpError(400, "Invalid quiz status");
    await store.mutate((current) => {
      const question = (current.quizQuestions || []).find((item) => item.id === match[1]);
      if (!question) throw new HttpError(404, "Question not found");
      question.status = input.status;
      recordAudit(current, actor, `Set quiz ${input.status}`, question.id);
    });
    return respond(200, { ok: true });
  }
  throw new HttpError(404, "Admin action not found");
}
