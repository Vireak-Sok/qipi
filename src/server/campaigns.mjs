import { todayInCambodia } from "../../public/js/shared.js";

export const campaignTypes = Object.freeze(["quiz"]);

export function campaignPhase(campaign, today = todayInCambodia()) {
  if (campaign.status !== "published") return campaign.status;
  if (today < campaign.startDate) return "upcoming";
  if (today > campaign.endDate) return "ended";
  return "active";
}

export function campaignDuration(startDate, endDate) {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000) + 1;
}

export function questionForDate(campaign, data, date = todayInCambodia()) {
  if (campaign.type !== "quiz" || date < campaign.startDate || date > campaign.endDate) return null;
  const day = campaignDuration(campaign.startDate, date) - 1;
  const ids = campaign.settings?.questionIds || [];
  if (!ids.length) return null;
  return (data.quizQuestions || []).find((item) => item.id === ids[day % ids.length]) || null;
}

export function campaignParticipationSummary(campaign, data, userId = "", today = todayInCambodia()) {
  const records = (data.campaignParticipations || []).filter((item) => item.campaignId === campaign.id);
  const mine = userId ? records.filter((item) => item.userId === userId) : [];
  const todayAttempt = mine.find((item) => item.date === today);
  const days = new Set(mine.map((item) => item.date)).size;
  const qualified = days >= (campaign.settings?.minParticipationDays || 1);
  return {
    participantsCount: new Set(records.map((item) => item.userId)).size,
    attemptsCount: records.length,
    participatedDays: days,
    correctDays: mine.filter((item) => item.correct).length,
    attemptedToday: Boolean(todayAttempt),
    todayResult: todayAttempt ? { correct: todayAttempt.correct, answerIndex: todayAttempt.answerIndex } : null,
    qualified
  };
}

export function publicCampaign(campaign, data, userId = "", today = todayInCambodia()) {
  const phase = campaignPhase(campaign, today);
  const summary = campaignParticipationSummary(campaign, data, userId, today);
  const question = phase === "active" && !summary.attemptedToday ? questionForDate(campaign, data, today) : null;
  return {
    id: campaign.id, type: campaign.type, title: campaign.title, description: campaign.description,
    startDate: campaign.startDate, endDate: campaign.endDate, phase,
    minParticipationDays: campaign.settings?.minParticipationDays || 1,
    ...summary,
    question: question ? { id: question.id, question: question.question, answers: question.answers } : null
  };
}
