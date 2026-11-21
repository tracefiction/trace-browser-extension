# Website access in Safari on iPhone and iPad

The Safari build (`npm run build:safari`) asks for `alarms`, `storage`, `nativeMessaging`, `activeTab` and `scripting`. It has no `tabs` permission, no required websites and no `content_scripts`. AO3 and FanFiction.net are optional websites, and Trace's own website isn't one of them, so opening Trace from Safari doesn't raise a website question. `activeTab` covers only the tab Trace was opened on, and the extension uses it to read that tab's address.

The optional websites are these five patterns:

- `https://*.archiveofourown.org/*`
- `https://*.archiveofourown.gay/*`
- `https://archive.transformativeworks.org/*`
- `https://www.fanfiction.net/*`
- `https://m.fanfiction.net/*`

The background registers the two page scripts (`trace-archive-automation-v1` and `trace-ao3-saved-filters-v1`) once `permissions.contains` says all five are allowed. It checks when it starts, on install and update, when Safari reports website access added or removed, and each time the popup opens. Story tabs that are already open get the same scripts after an update and when you allow the sites. Once those are in, it registers `trace-story-open-veil-v1` (at `document_start`) on its own. If Safari refuses that one, the refusal is logged and nothing else changes.

If a check can't finish, because Safari didn't answer or refused the registration, it's tried again after 1, 5, 30 and 180 minutes, then once a day.

The scripts are removed when access ends. Nothing on a story page can wake the background once they're gone, so they're only removed when two readings two seconds apart both say access is incomplete and Safari listed what's allowed both times. A reading that can't be taken removes nothing.

Login, sign-up, password, sign-in and logout pages are left out of every registered script. The background only asks Safari for tabs at story-site addresses, and only once all five are allowed.

Pages get Trace's scripts, and stories are saved, only once all five sites are allowed. After a partial grant, a refusal or a cancelled question, you can ask again.

Chrome and Firefox (`npm run build:release`) keep AO3 and FanFiction.net as required sites, with `tabs` and page scripts declared in the manifest.
