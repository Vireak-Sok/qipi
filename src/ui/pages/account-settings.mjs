// Account credentials and sessions live on a separate page from general preferences.
export const accountSettings = {
  tag: "section",
  props: { className: "account-settings-page settings-page", id: "account-settings-view", "aria-labelledby": "account-settings-page-title", hidden: true },
  html: `<header class="settings-header"><button type="button" class="settings-back" data-action="account-settings-back" aria-label="Back to settings"><svg class="heroicon" aria-hidden="true"><use href="/icons.svg#arrow-left"></use></svg></button><h1 id="account-settings-page-title" data-i18n="accountSettings">Account settings</h1></header><div id="account-settings-content" aria-live="polite"></div>`
};
