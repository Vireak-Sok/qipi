export const campaigns = {
  tag: "section",
  props: { className: "campaigns-page settings-page", id: "campaigns-view", "aria-labelledby": "campaigns-title", hidden: true },
  html: `<header class="settings-header"><button type="button" class="settings-back" data-action="campaigns-back" aria-label="Back to feed"><svg class="heroicon" aria-hidden="true"><use href="/icons.svg#arrow-left"></use></svg></button><h1 id="campaigns-title">Campaigns</h1></header><p class="campaigns-intro">Learn something new about travel and road safety. Answer the daily question to build your participation.</p><div id="campaigns-content" class="campaigns-content" aria-live="polite"></div>`
};
