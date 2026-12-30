import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createQipiHandler, createQipiServer } from "../server.mjs";
import { JsonStore, SupabaseStore } from "../src/store.mjs";
import { SupabaseAuthVerifier } from "../src/auth.mjs";
import { hashAdminPassword, createAdminSession, verifyAdminSession } from "../src/server/admin-credentials.mjs";
import { todayInCambodia } from "../public/js/shared.js";

test("separate admin credentials require a password and produce an expiring session", async () => {
  const password = "this-is-a-long-admin-test-password";
  const config = {
    adminUsername: "qipi-admin",
    adminPasswordHash: hashAdminPassword(password, "00112233445566778899aabbccddeeff"),
    secretKey: "isolated-test-signing-key"
  };
  const app = await fixture({ config, adminToken: "" });
  try {
    assert.equal((await app.request("/api/admin/login", "POST", { username: "qipi-admin", password: "wrong-password" })).status, 401);
    assert.equal((await app.request("/api/admin/login", "POST", { username: "other", password })).status, 401);
    const login = await app.request("/api/admin/login", "POST", { username: "qipi-admin", password });
    assert.equal(login.status, 200);
    assert.equal(login.body.username, "qipi-admin");
    assert.equal((await app.request("/api/admin/dashboard", "GET", undefined, { "x-admin-session": login.body.session })).status, 200);
    assert.equal((await app.request("/api/admin/dashboard", "GET", undefined, { "x-admin-session": `${login.body.session}x` })).status, 401);
    const expired = createAdminSession("qipi-admin", config, Date.now() - 13 * 60 * 60 * 1000);
    assert.equal(verifyAdminSession(expired, config), null);
  } finally { await app.close(); }
});

async function fixture(options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "qipi-test-"));
  const { server, ready } = createQipiServer({
    store: new JsonStore(join(directory, "store.json")),
    adminToken: "test-admin-secret",
    ...options
  });
  await ready;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, method = "GET", data, headers = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { ...(data ? { "content-type": "application/json" } : {}), ...headers },
      body: data ? JSON.stringify(data) : undefined
    });
    return { status: response.status, body: await response.json() };
  }
  async function close() {
    server.close();
    await once(server, "close");
    await rm(directory, { recursive: true, force: true });
  }
  return { base, request, close };
}

test("Supabase Auth protects posting and ties trip controls to accounts", async () => {
  const users = {
    "host-token": { id: "user-host", email: "host@example.test", displayName: "Host" },
    "traveler-token": { id: "user-traveler", email: "traveler@example.test", displayName: "Traveler" }
  };
  const app = await fixture({ authVerifier: { verify: async (token) => users[token] || null } });
  const host = { authorization: "Bearer host-token" };
  const traveler = { authorization: "Bearer traveler-token" };
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const tripInput = {
    routeId: "kampot-kep", title: "Account-based weekend trip", date,
    departureTime: "07:30", transport: "motorbike", seats: 2,
    meetingArea: "Kampot town", costStyle: "own", hostName: "Host"
  };
  try {
    assert.equal((await app.request("/api/trips", "POST", tripInput)).status, 401);
    assert.equal((await app.request("/api/trips", "POST", tripInput, { authorization: "Bearer invalid" })).status, 401);
    const created = await app.request("/api/trips", "POST", tripInput, host);
    assert.equal(created.status, 201);
    assert.equal(created.body.ownerToken, undefined);
    assert.equal(created.body.trip.hostVerified, true);
    const id = created.body.trip.id;

    assert.equal((await app.request(`/api/trips/${id}/requests`, "POST", { travelerName: "Guest" })).status, 401);
    assert.equal((await app.request(`/api/trips/${id}/close`, "POST", {}, traveler)).status, 403);
    assert.equal((await app.request(`/api/trips/${id}/requests`, "POST", { travelerName: "Host" }, host)).status, 409);
    const joined = await app.request(`/api/trips/${id}/requests`, "POST", { travelerName: "Traveler" }, traveler);
    assert.equal(joined.status, 201);
    assert.equal(joined.body.requestToken, undefined);
    assert.equal((await app.request(`/api/trips/${id}/requests`, "POST", { travelerName: "Traveler" }, traveler)).status, 409);
    const requestId = joined.body.request.id;
    assert.equal((await app.request(`/api/trips/${id}/requests/${requestId}`, "GET", undefined, host)).status, 403);
    assert.equal((await app.request(`/api/trips/${id}/requests/${requestId}`, "GET", undefined, traveler)).status, 200);
    const me = await app.request("/api/me", "GET", undefined, traveler);
    assert.equal(me.body.requests[0].trip.id, id);
    assert.equal((await app.request(`/api/trips/${id}/requests/${requestId}/decision`, "POST", { decision: "approved" }, host)).status, 200);
    assert.equal((await app.request(`/api/trips/${id}/close`, "POST", {}, host)).status, 200);
  } finally { await app.close(); }
});

test("Safety contacts stay private and live links stop exposing location when revoked", async () => {
  const users = { owner: { id: "owner-id" }, other: { id: "other-id" } };
  const app = await fixture({ authVerifier: { verify: async token => users[token] || null } });
  const owner = { authorization: "Bearer owner" };
  const other = { authorization: "Bearer other" };
  try {
    assert.equal((await app.request("/api/safety/contacts")).status, 401);
    const saved = await app.request("/api/safety/contacts", "POST", { name: "Friend", phone: "+855 12 345 678" }, owner);
    assert.equal(saved.status, 201);
    assert.equal((await app.request("/api/safety/contacts", "GET", undefined, other)).body.contacts.length, 0);
    assert.equal((await app.request(`/api/safety/contacts/${saved.body.contact.id}`, "DELETE", undefined, other)).status, 404);
    const started = await app.request("/api/safety/sessions", "POST", { minutes: 15 }, owner);
    assert.equal(started.status, 201);
    const id = started.body.session.id;
    assert.equal((await app.request("/api/safety/live", "GET", undefined, { "x-qipi-share-token": "invalid" })).status, 404);
    assert.equal((await app.request(`/api/safety/sessions/${id}`, "PATCH", { latitude: 11.56, longitude: 104.92, accuracy: 12 }, other)).status, 404);
    assert.equal((await app.request(`/api/safety/sessions/${id}`, "PATCH", { latitude: 11.56, longitude: 104.92, accuracy: 12 }, owner)).status, 200);
    const live = await app.request("/api/safety/live", "GET", undefined, { "x-qipi-share-token": started.body.token });
    assert.equal(live.body.session.latitude, 11.56);
    assert.equal(live.body.session.longitude, 104.92);
    assert.equal((await app.request(`/api/safety/sessions/${id}`, "PATCH", { stop: true }, owner)).status, 200);
    assert.equal((await app.request("/api/safety/live", "GET", undefined, { "x-qipi-share-token": started.body.token })).status, 404);
  } finally { await app.close(); }
});

test("Travel stories accept any destination without a fixed route or trip logistics", async () => {
  const app = await fixture({ authVerifier: { verify: async token => token === "author" ? { id: "author-id", displayName: "Author" } : token === "reader" ? { id: "reader-id", displayName: "Reader" } : null } });
  try {
    const created = await app.request("/api/trips", "POST", {
      kind: "story", destination: "Battambang", title: "A walk through Battambang", hostName: "Author",
      notes: "A relaxed evening by the river."
    }, { authorization: "Bearer author" });
    assert.equal(created.status, 201);
    assert.equal(created.body.trip.kind, "story");
    assert.equal(created.body.trip.destination, "Battambang");
    assert.equal(created.body.trip.routeId, "");
    const feed = await app.request("/api/trips");
    assert.ok(feed.body.trips.some(item => item.id === created.body.trip.id));
    assert.equal((await app.request(`/api/trips/${created.body.trip.id}/requests`, "POST", { travelerName: "Reader" }, { authorization: "Bearer reader" })).status, 409);
  } finally { await app.close(); }
});

test("access tokens are checked against Supabase Auth, not trusted from the browser", async () => {
  const token = "test-access-token-with-enough-characters";
  const verifier = new SupabaseAuthVerifier({
    url: "https://example.supabase.co", key: "public-key",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://example.supabase.co/auth/v1/user");
      assert.equal(options.headers.apikey, "public-key");
      assert.equal(options.headers.authorization, `Bearer ${token}`);
      return Response.json({ id: "user-id", email: "rider@example.test", user_metadata: { display_name: "  Rider  " } });
    }
  });
  assert.deepEqual(await verifier.verify(token), {
    id: "user-id", email: "rider@example.test", displayName: "Rider",
    avatarPath: "", homeBase: "", interests: [], bio: ""
  });
  assert.equal(await verifier.verify("short"), null);
});

test("routes and trip join flow persist, authorize, and enforce capacity", async () => {
  const app = await fixture();
  try {
    const routes = await app.request("/api/routes");
    assert.equal(routes.status, 200);
    assert.equal(routes.body.routes.length, 3);
    const rewrittenRoutes = await app.request("/api/index?_qipi_path=routes");
    assert.equal(rewrittenRoutes.status, 200);
    assert.equal(rewrittenRoutes.body.routes.length, 3);

    const futureDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const created = await app.request("/api/trips", "POST", {
      routeId: "bokor-day", title: "Morning ride to Bokor", date: futureDate,
      departureTime: "07:00", transport: "motorbike", seats: 1,
      meetingArea: "Kampot town center", costStyle: "shared",
      notes: "Daylight ride with breaks.", hostName: "Dara"
    });
    assert.equal(created.status, 201);
    assert.ok(created.body.ownerToken);
    const tripId = created.body.trip.id;

    const joined = await app.request(`/api/trips/${tripId}/requests`, "POST", { travelerName: "Sokha", message: "I ride regularly." });
    assert.equal(joined.status, 201);
    const requestId = joined.body.request.id;

    const denied = await app.request(`/api/trips/${tripId}/requests/${requestId}/decision`, "POST", { decision: "approved" }, { "x-host-token": "wrong" });
    assert.equal(denied.status, 403);

    const approved = await app.request(`/api/trips/${tripId}/requests/${requestId}/decision`, "POST", { decision: "approved" }, { "x-host-token": created.body.ownerToken });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.request.status, "approved");

    const privateStatus = await app.request(`/api/trips/${tripId}/requests/${requestId}`, "GET", undefined, { "x-request-token": joined.body.requestToken });
    assert.equal(privateStatus.body.request.status, "approved");
    const wrongStatus = await app.request(`/api/trips/${tripId}/requests/${requestId}`);
    assert.equal(wrongStatus.status, 403);

    const full = await app.request(`/api/trips/${tripId}`);
    assert.equal(full.body.trip.availableSpots, 0);
    assert.equal(full.body.trip.ownerTokenHash, undefined);
    const second = await app.request(`/api/trips/${tripId}/requests`, "POST", { travelerName: "Maly", message: "" });
    assert.equal(second.status, 409);
  } finally { await app.close(); }
});

test("Supabase store retries a conflicting write without losing the other update", async () => {
  let row = {
    version: 0,
    data: { trips: [], joinRequests: [], routeUpdates: [], reports: [], events: [] }
  };
  let injectedConflict = false;
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers.apikey, "test-secret");
    const target = new URL(url);
    if (options.method === "GET") return Response.json([structuredClone(row)]);
    if (options.method === "PATCH") {
      if (!injectedConflict) {
        injectedConflict = true;
        row = { version: 1, data: { ...row.data, events: [{ type: "other_writer" }] } };
      }
      if (target.searchParams.get("version") !== `eq.${row.version}`) return Response.json([]);
      row = JSON.parse(options.body);
      return Response.json([{ version: row.version }]);
    }
    throw new Error("Unexpected request");
  };
  const store = new SupabaseStore({ url: "https://example.supabase.co", key: "test-secret", fetchImpl });
  await store.mutate((data) => { data.trips.push({ id: "trip-1" }); });
  assert.equal(row.version, 2);
  assert.deepEqual(row.data.trips, [{ id: "trip-1" }]);
  assert.deepEqual(row.data.events, [{ type: "other_writer" }]);
});

test("Vercel-style rewritten request accepts a parsed JSON body", async () => {
  let data = { trips: [], joinRequests: [], routeUpdates: [], reports: [], events: [] };
  const store = {
    ready: Promise.resolve(),
    read: async () => structuredClone(data),
    mutate: async (change) => {
      const next = structuredClone(data);
      const result = await change(next);
      data = next;
      return result;
    }
  };
  const { handler } = createQipiHandler({ store });
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const req = {
    url: "/api/index?_qipi_path=trips",
    method: "POST",
    headers: { "content-type": "application/json" },
    socket: { remoteAddress: "127.0.0.1" },
    body: {
      routeId: "kampot-kep", title: "Weekend trip to Kep", date,
      departureTime: "07:30", transport: "motorbike", seats: 2,
      meetingArea: "Kampot town", costStyle: "own", hostName: "Dara"
    }
  };
  const res = {
    writeHead(status) { this.status = status; },
    end(payload) { this.body = JSON.parse(payload); }
  };
  await handler(req, res);
  assert.equal(res.status, 201);
  assert.equal(res.body.trip.title, "Weekend trip to Kep");
  assert.equal(data.trips.length, 1);
});

test("route notes require moderation, and reports can be resolved", async () => {
  const app = await fixture();
  try {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const submitted = await app.request("/api/routes/kampot-kep/updates", "POST", {
      nickname: "Vireak", visitedOn: yesterday, condition: "mixed",
      note: "Road was open, but check the weather before leaving."
    });
    assert.equal(submitted.status, 201);
    const before = await app.request("/api/routes/kampot-kep");
    assert.equal(before.body.updates.length, 0);

    const adminHeaders = { "x-admin-token": "test-admin-secret" };
    const overview = await app.request("/api/admin/overview", "GET", undefined, adminHeaders);
    assert.equal(overview.body.updates.length, 1);
    const approved = await app.request(`/api/admin/updates/${submitted.body.id}/decision`, "POST", { decision: "approved" }, adminHeaders);
    assert.equal(approved.status, 200);
    const after = await app.request("/api/routes/kampot-kep");
    assert.equal(after.body.updates.length, 1);

    const reported = await app.request("/api/reports", "POST", { targetType: "route", targetId: "kampot-kep", reason: "inaccurate", details: "Please review the timing." });
    assert.equal(reported.status, 201);
    const pending = await app.request("/api/admin/overview", "GET", undefined, adminHeaders);
    assert.equal(pending.body.reports.length, 1);
    await app.request(`/api/admin/reports/${reported.body.id}/resolve`, "POST", {}, adminHeaders);
    const resolved = await app.request("/api/admin/overview", "GET", undefined, adminHeaders);
    assert.equal(resolved.body.reports.length, 0);
  } finally { await app.close(); }
});

test("admin dashboard controls public posts and comments without exposing private data", async () => {
  const adminId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const memberId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const users = {
    "admin-session": { id: adminId, displayName: "Admin", email: "admin@example.test" },
    "member-session": { id: memberId, displayName: "Member", email: "member@example.test" }
  };
  const app = await fixture({
    config: { adminUserIds: [adminId] },
    authVerifier: { verify: async (token) => users[token] || null }
  });
  const owner = { authorization: "Bearer member-session" };
  const moderator = { authorization: "Bearer admin-session" };
  try {
    assert.equal((await app.request("/api/me", "GET", undefined, owner)).status, 200);
    const created = await app.request("/api/trips", "POST", {
      kind: "story", title: "Morning in Kampot", destination: "Kampot", notes: "A quiet walk by the river.", hostName: "Member"
    }, owner);
    assert.equal(created.status, 201);
    const tripId = created.body.trip.id;
    const comment = await app.request(`/api/trips/${tripId}/comments`, "POST", { body: "Lovely place" }, owner);
    assert.equal(comment.status, 201);
    const commentId = comment.body.comment.id;
    assert.equal((await app.request("/api/admin/dashboard", "GET", undefined, owner)).status, 403);
    const before = await app.request("/api/admin/dashboard", "GET", undefined, moderator);
    assert.equal(before.status, 200);
    assert.equal(before.body.posts[0].id, tripId);
    assert.equal(before.body.people[0].id, memberId);
    assert.equal(JSON.stringify(before.body).includes("member@example.test"), false);
    assert.equal((await app.request(`/api/admin/comments/${commentId}/visibility`, "POST", { hidden: true }, moderator)).status, 200);
    assert.equal((await app.request(`/api/trips/${tripId}/comments`)).body.commentsCount, 0);
    assert.equal((await app.request(`/api/admin/posts/${tripId}/visibility`, "POST", { hidden: true }, moderator)).status, 200);
    assert.equal((await app.request(`/api/trips/${tripId}`)).status, 404);
    assert.equal((await app.request(`/api/admin/posts/${tripId}/visibility`, "POST", { hidden: false }, moderator)).status, 200);
    assert.equal((await app.request(`/api/trips/${tripId}`)).status, 200);
    const after = await app.request("/api/admin/dashboard", "GET", undefined, moderator);
    assert.equal(after.body.audit.length, 3);
    assert.equal((await app.request(`/api/admin/people/${memberId}/status`, "POST", { suspended: true }, moderator)).status, 200);
    assert.equal((await app.request("/api/me", "GET", undefined, owner)).status, 403);
  } finally { await app.close(); }
});

test("quiz campaign schedules one daily answer per member and exports participation", async () => {
  const memberId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const app = await fixture({ authVerifier: { verify: async (token) => token === "quiz-member" ? { id: memberId, displayName: "Quiz Member" } : null } });
  const adminHeaders = { "x-admin-token": "test-admin-secret" };
  const memberHeaders = { authorization: "Bearer quiz-member" };
  try {
    const question = await app.request("/api/admin/quiz/questions", "POST", {
      question: "What does a red traffic light mean?",
      answers: ["Stop", "Speed up", "Turn only", "Keep going"], correctIndex: 0
    }, adminHeaders);
    assert.equal(question.status, 201);
    const questionId = question.body.question.id;
    assert.equal((await app.request(`/api/admin/quiz/questions/${questionId}/status`, "POST", { status: "published" }, adminHeaders)).status, 200);
    const today = todayInCambodia();
    const created = await app.request("/api/admin/campaigns", "POST", {
      type: "quiz", title: "Road safety week", description: "One question each day", startDate: today,
      endDate: today, questionIds: [questionId], minParticipationDays: 1
    }, adminHeaders);
    assert.equal(created.status, 201);
    const campaignId = created.body.campaign.id;
    assert.equal((await app.request(`/api/admin/campaigns/${campaignId}/status`, "POST", { status: "published" }, adminHeaders)).status, 200);
    const publicList = await app.request("/api/campaigns");
    assert.equal(publicList.status, 200);
    assert.equal(publicList.body.campaigns[0].phase, "active");
    assert.equal(publicList.body.campaigns[0].question.question, "What does a red traffic light mean?");
    assert.equal(JSON.stringify(publicList.body).includes("correctIndex"), false);
    assert.equal((await app.request(`/api/campaigns/${campaignId}/answer`, "POST", { answerIndex: 0 })).status, 401);
    const answered = await app.request(`/api/campaigns/${campaignId}/answer`, "POST", { answerIndex: 0 }, memberHeaders);
    assert.equal(answered.status, 201);
    assert.equal(answered.body.correct, true);
    assert.equal(answered.body.campaign.qualified, true);
    assert.equal((await app.request(`/api/campaigns/${campaignId}/answer`, "POST", { answerIndex: 1 }, memberHeaders)).status, 409);
    const mine = await app.request("/api/campaigns", "GET", undefined, memberHeaders);
    assert.equal(mine.body.campaigns[0].question, null);
    assert.equal(mine.body.campaigns[0].participatedDays, 1);
    const participants = await app.request(`/api/admin/campaigns/${campaignId}/participants`, "GET", undefined, adminHeaders);
    assert.equal(participants.body.participants.length, 1);
    assert.equal(participants.body.participants[0].userId, memberId);
    const exportResponse = await fetch(`${app.base}/api/admin/campaigns/${campaignId}/participants.csv`, { headers: adminHeaders });
    assert.equal(exportResponse.status, 200);
    assert.match(exportResponse.headers.get("content-disposition"), /attachment/);
    assert.match(await exportResponse.text(), new RegExp(memberId));
    assert.equal((await app.request(`/api/admin/campaigns/${campaignId}/status`, "POST", { status: "archived" }, adminHeaders)).status, 200);
    assert.equal((await app.request("/api/campaigns")).body.campaigns.length, 0);
  } finally { await app.close(); }
});
