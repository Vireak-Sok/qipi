import { randomUUID } from "node:crypto";
import { todayInCambodia } from "../../public/js/shared.js";
import { HttpError, body, createResponder } from "./http.mjs";
import { campaignPhase, publicCampaign, questionForDate } from "./campaigns.mjs";

export async function handleCampaignRoutes({ req, res, path, method, store, userFor }) {
  if (!path.startsWith("/api/campaigns")) return false;
  const respond = createResponder(res);
  if (path === "/api/campaigns" && method === "GET") {
    const user = await userFor(req);
    const data = await store.read();
    const campaigns = (data.campaigns || []).filter((item) => item.status === "published")
      .sort((a, b) => b.startDate.localeCompare(a.startDate))
      .map((item) => publicCampaign(item, data, user?.id || ""));
    return respond(200, { campaigns, timeZone: "Asia/Phnom_Penh" });
  }

  const answerMatch = /^\/api\/campaigns\/([0-9a-f-]{36})\/answer$/i.exec(path);
  if (answerMatch && method === "POST") {
    const user = await userFor(req, { required: true });
    const input = await body(req);
    const answerIndex = Number(input.answerIndex);
    if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex > 3) throw new HttpError(400, "Choose one answer");
    const result = await store.mutate((data) => {
      const campaign = (data.campaigns || []).find((item) => item.id === answerMatch[1]);
      if (!campaign || campaignPhase(campaign) !== "active") throw new HttpError(404, "Quiz is not open today");
      const today = todayInCambodia();
      data.campaignParticipations ||= [];
      if (data.campaignParticipations.some((item) => item.campaignId === campaign.id && item.userId === user.id && item.date === today)) {
        throw new HttpError(409, "You already answered today's quiz");
      }
      const question = questionForDate(campaign, data, today);
      if (!question) throw new HttpError(503, "Today's question is unavailable");
      const attempt = {
        id: randomUUID(), campaignId: campaign.id, type: "quiz", userId: user.id,
        date: today, questionId: question.id, answerIndex,
        correct: answerIndex === question.correctIndex, createdAt: new Date().toISOString()
      };
      data.campaignParticipations.push(attempt);
      return { correct: attempt.correct, campaign: publicCampaign(campaign, data, user.id, today) };
    });
    return respond(201, result);
  }
  throw new HttpError(404, "Campaign not found");
}
