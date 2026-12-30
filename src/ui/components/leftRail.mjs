import { navigation } from "./navigation.mjs";
// Static, trusted markup. Dynamic values belong in the page controller.
export const leftRail = {
  tag: "aside",
  props: {"className": "left-rail", "aria-label": "Community navigation"},
  html: `<button class="rail-profile" type="button" data-action="account" aria-label="View profile"><span class="profile-avatar" id="rail-avatar">Q</span><div><strong id="rail-user-name" data-i18n="guestTraveler">Guest traveler</strong></div></button>
        <nav class="rail-nav">${navigation()}<a href="/campaigns" data-page-view="campaigns" class="rail-campaigns">Daily quiz</a><button type="button" class="rail-notifications" data-action="open-notifications" aria-label="Notifications"><svg class="heroicon" aria-hidden="true"><use href="/icons.svg#bell"></use></svg><span data-i18n="notifications">Notifications</span><b class="notification-badge" data-notification-badge aria-hidden="true" hidden></b></button><button type="button" class="rail-create" data-action="create-trip" aria-label="Create a post"><svg class="heroicon" aria-hidden="true"><use href="/icons.svg#plus"></use></svg><span data-i18n="createPostAction">Create a post</span></button></nav>`
};
