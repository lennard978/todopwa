# Owner device acceptance

Use a fresh browser profile or an isolated test installation, and use synthetic tasks and a synthetic backup. Record the model, OS, browser version, test date, and any failures. The owner checks physical devices before final release certification.

| Surface | How to start |
| --- | --- |
| Android Chrome | Open TODOPWA in Chrome. Test the browser tab first. Open Chrome’s menu and choose its install or home-screen option when shown. |
| Installed Android PWA | Launch from the home screen. Confirm the app name, orange icon, standalone layout, and launch URL. |
| iPhone Safari | Open TODOPWA in Safari. Check the browser tab, then choose Share, Add to Home Screen, and Open as Web App when offered. |
| Installed iPhone Home Screen PWA | Launch from the Home Screen. Check the icon, standalone view, safe-area padding, and separate browser permission behavior. |
| Desktop browser | Open TODOPWA in a clean browser profile. Use the visible install control if the browser offers one. Repeat the reload, update, keyboard, and backup checks. |

For each surface:

1. Visit Dashboard, Today, Inbox, Calendar, Projects, Insights, and Settings. On mobile, open More, expand Project lists, and visit a list. Rotate the device and check that the bottom bar and dialogs leave buttons reachable.
2. Add a task, then edit it with the virtual keyboard open. Use a long title, list name, and tag. Save, complete, and reopen the task. Confirm that the draft and focus behave predictably when closing the editor.
3. In a synthetic IndexedDB workspace, switch Calendar between week and month. Add a daily repetition, complete one occurrence, and confirm its history. Set a near-future reminder and leave the app visible. Confirm that the in-app reminder appears and can be acknowledged. Browser notification permission and display are optional.
4. While online, let the app finish caching. Turn on airplane mode or disable the network. Reopen the app, complete another synthetic task, inspect Calendar and Insights, and verify persistence after a reload. Re-enable the network afterward.
5. In Settings, save a JSON backup, locate it in the device’s file manager, and verify the filename. Select it using the platform file picker. Review counts, cancel once, then confirm replacement in the synthetic workspace. Reload and confirm the expected state. Make the same check offline if the file is available locally.
6. During an available worker update, leave a draft open in one app tab. Verify the update notice and confirm the draft stays available. Finish or discard the draft yourself, close all TODOPWA tabs and standalone windows, and reopen. Check that the next version opens with tasks and backup controls intact.

Record any unavailable install, notification, download, file-picker, or worker behavior as evidence, including the exact prompt or error. Keep physical results separate from Playwright engine tests.
