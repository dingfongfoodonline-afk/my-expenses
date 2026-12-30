# My Expenses — private iPhone expense tracker (PWA)

Static files only. Host this folder on any HTTPS static host (GitHub Pages, Netlify, Cloudflare Pages…),
open the URL in iPhone Safari → Share → Add to Home Screen.

All data (entries, photos, settings) is stored in the phone's browser storage (IndexedDB) for that URL only.
The hosted files contain no data. Keep the same URL forever — a different URL = a different, empty storage.
Use Settings → Export backup regularly; Restore from backup on a new phone/URL.

Files: index.html, style.css, logic.js (pure logic), db.js (IndexedDB), app.js (UI), sw.js (offline), manifest.json, icons/.

## Encryption (v1.3.0, optional — Settings → Security)
- Turning it on creates a random AES-256-GCM data key. Every stored record and photo is encrypted with it, each with a fresh 12-byte IV.
- The data key is never stored in the clear. It is wrapped twice:
  - by your passcode (PBKDF2-SHA256, 600,000 iterations, random salt);
  - by Face ID, using the WebAuthn PRF extension plus HKDF, on devices that support PRF. Otherwise it is passcode-only.
- The app locks at launch and after more than 60 s in the background. The key lives in memory only and is cleared on lock.
- **If you forget the passcode AND lose Face ID access (new phone, reset, credential removed), the data cannot be recovered.** Keep an exported backup.
- Backups are encrypted with a passcode you choose at export by default. Plain JSON export is available with a warning. Import accepts encrypted, plain and older backup formats.
- No network requests are made. A strict Content-Security-Policy is set.

## Accounts (v1.4.0)
- The balance card holds a list of accounts. Each has a name, a type (Bank ธนาคาร / Cash เงินสด), a balance and its own last-updated time. The time is set only when that balance changes.
- Use "+ Add account · เพิ่มบัญชี" to add one. Tap an account to edit it. Swipe left or use the header Delete to remove it. The last account can't be deleted.
- รวม = all accounts + pending entries. "Received + add to bank" goes to the first Bank account.
- The old single bank balance migrates to an account named เงินในธนาคาร and keeps its timestamp. Accounts are stored encrypted when encryption is on.
- Backups are format 4 and include accounts. Older backups (single bank, grouped) still import.

## KBank SMS (v1.5.0)
- **📋 Paste KBank SMS** on the balance card, or in an account's sheet, reads the clipboard. It parses the balance after `เหลือ` and asks before updating.
- Links like `?setbal=1234.56&acct=<name>&src=kbank-sms` or `?sms=<SMS text>` show a confirm after unlock, then clear the query string.
- Find the helper URL under Settings → SMS auto-update.
- See SHORTCUT.md for the iOS Shortcuts setup and caveats. Home-screen apps don't share storage with Safari.

## Money Mother (v1.6.0)
- The second tab logs money you spent for your mother and should get back. Each item has a name, amount, date (defaults to today), and an optional note and photo.
- Tap the circle to mark an item repaid, and tap it again to move it back to owed. Swipe left or use the header Delete to remove an item. Press and hold an item to preview its photo.
- The card shows **Mom owes** (outstanding) and **Repaid**. These totals are completely separate from Main Money's รวม and the bank accounts.
- Items live in their own IndexedDB store (`mmitems`, DB v3; the upgrade is additive). They are encrypted with the same data key when encryption is on, and included in backups (format 5). Older backups without Money Mother still import.

## Export report (v1.6.0)
- **Export report** on both tabs draws a designed PNG on the device with `<canvas>` (`export.js`). It has a summary header, then a card per entry with its photo, amount and date/time.
- Thai text uses the system fonts. No network, nothing uploaded.
- On iPhone the share sheet saves or sends the image. Elsewhere it downloads. **Save / Share PDF…** (v1.8.4) gives a real PDF file made on the phone (one page per report page) through the share sheet (Save to Files, AirDrop, Print, LINE…), or downloads it where sharing isn’t available. **Print…** is only shown in a normal browser tab: iOS Home Screen apps silently ignore `window.print()`, which is why the old “Print / PDF” button seemed to do nothing.

## Updates & export fixes (v1.6.1)
- Fixed "Export does nothing" on iPhone: the old service worker could run a new `index.html` with an old cached `app.js`. The service worker now keeps one versioned cache. It installs atomically, checking that every file has the matching version, and serves the cached `index.html`. The app checks that its page, `app.js` and `export.js` versions match; if they don't, it clears the caches and reloads once.
- New versions apply automatically: the app checks for an update each time it comes to the foreground and reloads once the update is ready.
- Export shows a "Creating report…" dialog straight away, and any error appears in a dialog or toast instead of failing silently.
- Big reports are split into several PNG pages so they stay inside iOS canvas limits. Photos are decoded one page at a time, and Share/Download/Print handle all the pages.
- Deploy tip: upload all files in one commit, or upload `sw.js` last.

## Last updated times (v1.6.2)
- At the very top of Main Money and Money Mother, each tab shows two times of its own:
  - **Balance updated · ยอดอัปเดต**: the last change to a total. This covers adding or deleting an entry, changing an amount, marking received/repaid or moving an item back, changing an account balance (including SMS link and Paste), adding or deleting an account that has money in it, and a restore that changes totals.
  - **Other update · อัปเดตอื่นๆ**: the last change that left every total the same. This covers name, note, date, tag, photo, account rename, a 0-balance account, a snapshot, and a restore with the same totals.
- Viewing, reloading, unlocking and exporting never change either time.
- How it works: every database write reports which tab it touched (db.js). The app then compares that tab's totals with the totals at the last change and bumps exactly one of the two times.
- The times are stored with the data, encrypted when encryption is on, and included in backups. Data saved before v1.6.2 starts from the newest account/entry timestamp.
- The exported report header shows both times.

## Several photos per item + Money Mother import file (v1.6.3)
- Each entry can now hold several photos. In the item sheet, the first photo is the main one (list thumbnail and long-press preview). The others show as a row of thumbnails: tap one to view it, × to remove it, or **+ Add photo** to add more (you can pick several photos at once). **Remove** on the main photo promotes the next one, and **Replace** swaps only the main photo.
- The list row shows `📷 4` when an item has 4 photos. Export reports draw every photo in full (receipts are never cropped), with one extra photo card per additional photo.
- Extra photos are encrypted like the main photo and included in backups (`morePhotos`).
- A backup file marked `"partial": ["moneyMother"]` is a Money Mother-only file. Settings → Import shows **Add to Money Mother?** with Add and Cancel only (no Replace). It adds or updates those items by id, so importing the same file twice does not duplicate them, and it never changes Main Money.

## App lock toggle (v1.6.4)
- Settings → Security has one **App lock · ล็อกแอป** switch.
- **Turning it on** the first time asks you to set a passcode (typed twice), then offers Face ID. Your data and photos are then encrypted (AES-256-GCM).
- **Turning it off** needs your current passcode. Face ID alone is not enough. After that the app opens with no unlock screen, and Settings shows: "⚠️ Lock is off: anyone with this phone can open the app."
- **How lock-off storage works:** records and photos stay encrypted on the phone. The data key is kept on the phone (kv `dekOpen`) so the app can open without asking. In practice that is as open as plain storage, which is why the warning is shown. Your passcode and Face ID set-ups are kept, so turning the lock back on only asks for your passcode and then deletes the stored key. Nothing is re-encrypted, so there is no migration risk. If you forgot the passcode while the lock is off, you can set a new one at that point.
- If you had the lock on before v1.6.4, it stays on. Nothing to migrate, and no data changes.

## Google Drive auto-backup (v1.7.0)
- Settings → **Google Drive backup**, then **Auto-backup to Drive**. The one-time Google setup is in `DRIVE-SETUP.md`. The Client ID goes in `drive.js` (`CLIENT_ID`).
- The backup is ONE file, `my-expenses-backup.json`, in your Drive. About 5 s after your last change the app overwrites it by its file ID (PATCH, resumable upload). If you deleted the file, it is created again.
- The file is encrypted on the phone (AES-256-GCM, key from PBKDF2-SHA256 with 600k rounds) using your app passcode (lock on) or a backup passcode set at Drive setup (lock off). It is the same format as an encrypted export, so **Restore from backup…** with the file and passcode also works.
- Settings shows **Last Drive backup** (time and status). **Restore from Drive…** asks for the passcode, shows a preview of the counts, then replaces everything.
- Sign-in uses Google Identity Services (token client, `drive.file` scope). Expired tokens are renewed silently when possible. Otherwise **Reconnect Drive** appears, and the pending change is uploaded after you reconnect.
- The CSP is relaxed only for accounts.google.com, apis.google.com, www.googleapis.com and oauth2.googleapis.com. Nothing contacts Google until you turn the backup on.

## Balance & pending history, moving items (v1.7.1)
- **Balance history · ประวัติยอดเงิน:** whenever an account balance or the Main Money **Pending · รอรับ** total changes, the app logs a row: time, account, old → new, change and the cause. Causes include manual edit, KBank SMS, an entry being added, edited, received, deleted or moved, an import or a restore.
  - Open it by tapping the "Balance updated" line, the Total, the 📈 button, or the Pending box (which opens Pending history).
  - Newest first, grouped by day, with a filter by account. Increases show in green, decreases in red, with a line chart.
- **Pending updated · อัปเดตรอรับ:** a third time on the Main Money stamp line, showing when the Pending total last changed.
- The history lives in the encrypted vault (kv `history`). It is part of backups, Drive backups and restores. When you upgrade from an older version, one starting row is created per account plus one for Pending.
- **Move between Main Money and Money Mother:** in an item's edit sheet, tap "↔ Move to Money Mother" or "↔ Move to Main Money". Photos, date, note and amount are kept, and the status becomes Owed or Pending.
  - Main Money entries don't belong to an account, so no account question is asked.
  - If a received Main entry had been added to the bank, you can subtract it while moving.

## Master password (v1.7.2)
Settings → Security → **🔑 Master password · รหัสหลัก**.
- **Create master password** appears when none is set (e.g. a phone that only ever used Face ID). Face ID confirms it's you, then you type the new password twice.
- Turning **App lock off** needs the master password. If there isn't one yet, tapping the switch goes straight to *Create master password*, then turns the lock off.
- **Change master password**: type the current one, or tap *Forgot it? Verify with Face ID*.
- If neither works, the app explains the way out: export a backup (the app is open, so nothing is lost) → Erase all data → Restore → set a new master password.

## Money Mother linked entry (v1.8.1)
Main Money has one special entry, marked **🔗 Money Mother**. Its amount always equals the Money Mother headline **“Mom owes · แม่ค้าง”** (everything still owed by Mom) and updates by itself whenever Money Mother changes (add, edit, delete, repaid, move, import, restore).
- First launch of 1.8.1 turns the existing **“เบิก 8/26”** entry into it (title, date, note and photos kept). If there is none, an entry called “Money Mother · เงินแม่” is created. There is only ever one.
- It counts in Pending · รอรับ like any pending entry. Every change is logged in Pending history as “Money Mother changed”.
- The amount can't be typed; the name, note and photos can. It can't be swiped away, deleted or moved to Money Mother.
- **Unlink** (in its sheet) turns it back into a normal entry with the current amount. A normal pending entry can be linked again with “🔗 Link to Money Mother total” (only when no linked entry exists).

## Edit the Bank amount in place (v1.8.2)
On Main Money, tap the Bank **amount** (it has a dotted underline and ✎) to type a new balance right there. Enter, ✓ or tapping away saves; Esc cancels. Saving is the same as editing the account's amount: the time updates, Balance history logs "Manual edit", Total refreshes.
Tapping anywhere else on the Bank card still opens the account page as before. With several accounts the card shows a sum, so tapping the amount opens the accounts list instead.

## Recurring salary (v1.8.3)
Main Money has one pinned **💰 Salary · เงินเดือน** entry, named like **เงินเดือน 11/26**.
- Default amount ฿76,125, editable. This is your salary from then on, not a one-off.
- The **Count in Total** switch: On = the amount is included in Pending and Total; Off = the entry stays (amount kept) but is left out of the totals.
- The month updates by itself on the 1st of each month (the pay day, default the 1st, is configurable in the entry sheet and is stored as the entry date). You don’t add a new entry each month.
- Past months are listed in the entry sheet and in Pending / Salary history (cause “Salary · เงินเดือน”).
- It can’t be deleted, moved, or marked received. There is only ever one.

## Mom returned · แม่คืนเงิน (v1.8.5)
On the Money Mother tab, the green **Mom returned · แม่คืนเงิน** button (shown only while Mom owes more than ฿0) opens a sheet:
- **Return all · คืนทั้งหมด**: the full owed total and count; one tap on *Return all* marks every owed entry repaid.
- **Partial · คืนบางส่วน**: tick the entries Mom paid back (tap a row, or *Select all* / *Clear*); a live total shows the selected amount and what is still owed after.
Settled entries become **Repaid · คืนแล้ว** with today's date (same as marking one repaid). Nothing is deleted and bank balances are not changed. The linked Main Money entry follows the new owed total immediately, and Pending history gets one row, e.g. “Money Mother changed · Mom returned ฿1,400 (2 entries)”. The toast offers **Undo** for 7 seconds. Any repaid entry can still be moved back to owed later.

## Pending · รอรับ entries (v1.8.6)
Tapping the **Pending · รอรับ** box on Main Money now opens a sheet listing exactly the entries that make up Pending: 💰 Salary (when on), 🔗 Money Mother (= Mom owes) and every pending entry, with name, date and amount. The rows add up to the Pending total shown at the top and in the footer. Tap a row to open its own sheet (normal entries: edit name, amount, date, note, photos; Salary: amount/on-off/payday; Money Mother: auto amount), and Save or Cancel brings you back to the list. ＋ adds an entry. A salary that is turned off is shown under "Not counted". **Pending history** is one tap away at the bottom, and the "Pending updated" time is shown at the top.

## Multi-select and Scan receipt (v1.8.7)
**Select several entries** on Main Money or Money Mother: tap **Select · เลือก** on the list, or long-press a row. Tick rows (or Select all / Clear). A bar above the tab bar offers:
- **Received / Repaid** (or “back to pending / owed” when the selection is already received)
- **Move** between Main Money and Money Mother
- **Copy** as text
- **Delete** (with confirm)
The 💰 Salary and 🔗 Money Mother linked entries can’t be included (they have their own rules). Bulk received/repaid writes once, logs one Pending history row, updates the linked Money Mother amount, and offers **Undo**. Cancel or Done leaves Select mode; a normal tap still opens the edit sheet.

**Add an entry** with ＋ and choose:
- **Enter manually · กรอกเอง** — the usual form
- **Scan receipt · สแกนใบเสร็จ** — pick a photo of a receipt or bank slip. Amount and date are read **on this phone** with Tesseract (English + Thai), nothing is uploaded. The name is left empty for you to type. The photo stays attached. If reading fails, a toast says so and you can type the amount yourself. You can also tap **Scan · อ่านยอด** on a photo already attached to an entry.

## Choose where Received money goes (v1.8.8)
Marking an entry (or several selected entries) **Received + add to bank**, or switching an entry to Received in its edit sheet, asks **which account** the money goes into. The picker lists every Main Money account with its icon, name and balance, including 💵 **Cash** accounts. If there is no Cash account yet, a **Cash · เงินสด** choice appears and creates one. With only one account and a Cash account already present, the picker is skipped.

The entry remembers the account it was added to, so **Undo**, **Back to pending + subtract**, and **Move + subtract** take the money back out of that same account (entries received before 1.8.8 are treated as added to the first Bank account, as before). History notes the account, e.g. `Received ฿3,000 (2 entries) → Salary Account`.

## Money Mother repaid → account, Reset, months (v1.8.9)
- **Repaid adds the money to an account.** Ticking a Mom entry Repaid, using multi-select Repaid, switching it to Repaid in its edit sheet, or **Mom returned · แม่คืนเงิน** (all or chosen entries) now asks **Repaid + add ฿X to an account…** or **Repaid only (don't change balance)**. The account picker lists every bank account plus 💵 Cash (it creates a Cash account if there isn't one yet). The chosen balance goes up, with its Updated time and a Balance history row. The Mom entry remembers the account (`addedToBank` + `addedToBankAcctId`, kept in backups), so **Undo**, **Back to owed + subtract** and **Move + subtract** take the money out of that same account. The linked Main Money entry still equals what Mom owes.
- **Reset** on the Repaid section clears every repaid Mom entry after a confirmation (shows how many and the total). Owed entries and bank/cash balances are not touched. Undo is offered.
- Repaid entries are grouped into **collapsible months** (by repaid date, newest first; e.g. "December 2026 · ธ.ค. 2569 — ฿3,500 · 3 entries"), collapsed by default. Tap a month to open it.

## What if purchase planner (v1.8.10)
Open **What if** in the bottom bar, or **What if · ถ้าซื้อ…** on Main Money. Add as many planned purchases as you like, each with a name, amount, optional date and optional note. Switch entries on or off to compare scenarios, reorder them under **My order**, or sort **By date** to see the running money left.

Money left starts from your current **Bank + Cash** by default. Switch to **Total** to also include Pending (salary when on, and Money Mother). A negative result is shown in red with the shortage.

This is a separate plan: it never changes real balances, entries, Money Mother or history. It is saved in IndexedDB (encrypted when the lock is on) and included in backups and restore. Restoring an older backup that has no planner keeps the current plan.

## What if installments (v1.8.11)
Turn on **💳 Installment · ผ่อนชำระ** in a planned purchase. The amount becomes the total price. Enter an optional deposit and its date, then type each installment amount yourself and choose its month or an exact date. Lines can be reordered or deleted. The tally shows how much of the total is still unallocated, or if you are over (saving is still allowed).

The **What if** tab has three views for installment purchases:
- **Full total:** subtract the full price.
- **By date (default):** subtract only payments due by the as-of date. It starts at the end of this month; use the arrows to step by month, pick any date, or choose Today or All. A payment timeline shows the running money left. Month-only installments count from the first day of that month.
- **Remaining owed:** subtract total price minus deposit.

Plain purchases are still single payments. In By date, a plain purchase counts when its date is on or before the as-of date; one without a date always counts. Unallocated amounts are shown on the entry but are not subtracted in By date.
