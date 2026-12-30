import { $, esc } from "./core.js";

export function createCampaignController({ api, auth, setPageView, toast, openAuth }) {
  let requestId = 0;
  let campaigns = [];
  const root = () => $("#campaigns-content");
  const date = (value) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));

  function renderLoading() {
    root().innerHTML = `<div class="campaign-skeleton" aria-hidden="true"><i></i><i></i><i></i><i></i></div>`;
  }

  function campaignMarkup(item) {
    const phase = item.phase === "active" ? "Open now" : item.phase === "upcoming" ? "Coming soon" : "Ended";
    const progress = auth.user ? `<div class="campaign-progress"><strong>${item.participatedDays} of ${item.minParticipationDays} days</strong><span>${item.qualified ? "Participation goal reached" : "toward the participation goal"}</span></div>` : "";
    const answers = item.question?.answers.map((answer, index) => `<label class="campaign-answer"><input type="radio" name="answerIndex" value="${index}" required><span>${esc(answer)}</span></label>`).join("") || "";
    let body = "";
    if (item.phase === "active" && item.attemptedToday) body = `<div class="campaign-result ${item.todayResult?.correct ? "correct" : ""}"><strong>${item.todayResult?.correct ? "Correct answer!" : "Answer recorded"}</strong><span>Come back tomorrow for another question.</span></div>`;
    else if (item.phase === "active" && !auth.user) body = `<div class="campaign-gate"><p>Sign in to answer today’s question and track your participation.</p><button type="button" class="button button-primary" data-campaign-signin>Sign in to play</button></div>`;
    else if (item.phase === "active" && item.question) body = `<form class="campaign-question" data-campaign-id="${esc(item.id)}"><h3>Today’s question</h3><p>${esc(item.question.question)}</p><div class="campaign-answers">${answers}</div><button type="submit" class="button button-primary">Submit answer</button></form>`;
    else if (item.phase === "active") body = `<p class="campaign-muted">Today’s question is unavailable. Please check back later.</p>`;
    return `<article class="campaign-card"><div class="campaign-card-top"><span class="campaign-type">Daily quiz</span><span class="campaign-phase">${phase}</span></div><h2>${esc(item.title)}</h2>${item.description ? `<p class="campaign-description">${esc(item.description)}</p>` : ""}<p class="campaign-dates">${date(item.startDate)} – ${date(item.endDate)}</p>${progress}${body}</article>`;
  }

  function render() {
    const list = root();
    if (!campaigns.length) {
      list.innerHTML = `<div class="campaign-empty"><h2>No campaigns right now</h2><p>New quizzes will appear here when they’re ready.</p></div>`;
      return;
    }
    list.innerHTML = campaigns.map(campaignMarkup).join("");
  }

  async function openCampaignsPage() {
    setPageView("campaigns");
    renderLoading();
    const current = ++requestId;
    try {
      const result = await api("/api/campaigns");
      if (current !== requestId) return;
      campaigns = result.campaigns || [];
      render();
    } catch (error) {
      if (current !== requestId) return;
      root().innerHTML = `<div class="campaign-empty"><h2>Couldn’t load campaigns</h2><p>Please try again.</p><button type="button" class="button button-ghost" data-campaign-retry>Retry</button></div>`;
      toast(error.message, true);
    }
  }

  root().addEventListener("click", (event) => {
    if (event.target.closest("[data-campaign-retry]")) openCampaignsPage();
    if (event.target.closest("[data-campaign-signin]")) openAuth("signin");
  });
  root().addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-campaign-id]");
    if (!form) return;
    event.preventDefault();
    const answerIndex = Number(new FormData(form).get("answerIndex"));
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      await api(`/api/campaigns/${encodeURIComponent(form.dataset.campaignId)}/answer`, { method: "POST", data: { answerIndex } });
      const result = await api("/api/campaigns");
      campaigns = result.campaigns || [];
      render();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  });
  return { openCampaignsPage, renderLoading };
}
