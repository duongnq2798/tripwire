# Tripwire: đề xuất kể chuyện bằng dữ liệu cho người không biết gì về crypto

Mình đã mở lại trang chủ, /check, /policy, /limits, /runs và /sources trên bản live (chỉ đọc, không sửa file nào). Các câu tiếng Anh trích trong bảng bên dưới là chữ đang có trên site.

Vấn đề cốt lõi: hiện mỗi trang kể theo thứ tự **cơ chế → bằng chứng → lời miễn trừ → tình trạng của máy**. Người đọc được nghe "hãy tin chúng tôi, đã kiểm tra rồi" trước khi biết chuyện gì xảy ra và ai bị ảnh hưởng. Nên đổi thành **chuyện gì xảy ra → ai chịu thiệt → bằng chứng → giới hạn**. Phần cho chuyên gia vẫn giữ nguyên, chỉ lùi xuống một lần bấm.

Có một điểm mình **không làm theo bản phê bình**: không dùng chữ "rug pull" hay "scam" trong giao diện. Thay vào đó, site nêu **sự thật về hành vi**, ví dụ "ví tạo pool cũng là ví rút tiền, 35 phút sau khi tạo". Như vậy người đọc tự hiểu mà không cần site gán động cơ.

---

## 1. Câu chuyện một câu và thứ tự đọc trang chủ

**Câu chuyện một câu (bản tiếng Anh dùng trên site):**
> *New coins on Solana trade against a shared pot of money. Tripwire checks the 107 busiest pots every 15 minutes. When someone takes the money out (often the wallet that created the coin, minutes after launch), it shows who, how much, what happened to the price, and the public record that proves it.*

**Thứ tự các khối trên trang chủ, từ trên xuống:**

1. **Banner trên cùng** (nói lời hứa, bỏ thuật ngữ): *"Fixed public rules · every number links to its source · records can't be edited later · what it cannot see →"*
2. **Hero, phần chữ.** Tiêu đề nói hậu quả, câu cũ lùi xuống làm tiêu đề phụ.
   - H1: *"When the money behind a new coin is pulled out, people holding it are left with almost nothing to sell into."*
   - Sub: *"Tripwire checks the 107 busiest Solana trading pots every 15 minutes, catches each withdrawal, and shows the proof."*
   - Dòng nhỏ: *"When liquidity leaves a new Solana token's pool, this line trips."* (giữ cho chuyên gia)
3. **Dải truyện 3 ô "Before → What happened → After"**, lấy từ alert mới nhất, số nào cũng mở được receipt.
4. **Thẻ alert hiện tại**, giữ nguyên số khổng lồ và đường gãy, nhưng đổi thứ bậc: đô la đứng trước, SOL xuống dòng hai.
5. **Câu trung lập về bằng chứng**, đặt ngay dưới thẻ: *"Taking money out is not proof of wrongdoing. Sometimes it is routine, like moving to another exchange. We show what happened, not why."*
6. **Ô tra cứu "Is my coin in here?"**, dẫn sang /check.
7. **"How common is this?"**: con số đặt làm tiêu đề, kèm biểu đồ 107 chấm (xem mục 3).
8. **Feed**, nhóm theo sự thật chứ không theo mức độ, mỗi thẻ có 3 chip.
9. **"Is it running?"**, mở đầu bằng một câu trả lời trọn vẹn rồi mới đến các ô chi tiết.
10. **"Get alerts"**: RSS/JSON hiện rõ (sau này thêm Telegram/X), kèm "Before you buy, paste the coin here".
11. Footer: "How it works", glossary, /limits, /sources.

---

## 2. Trang mới (chỉ những trang đáng có)

| Trang | Mục đích | Nội dung chính |
|---|---|---|
| **/how-it-works** (P1) | Giải thích cho người zero-knowledge trong 60 giây; dùng làm cảnh mở đầu video demo | (1) **Phép so sánh "ngăn kéo tiền của quầy đổi tiền"**, có hình vẽ: coin mới được mua bán qua một cái pot gồm coin và SOL. Ai muốn bán coin thì lấy tiền từ pot. (2) Khi người góp pot rút hết tiền, pot rỗng, người đang giữ coin gần như không còn chỗ để bán. (3) Tripwire làm gì: mỗi 15 phút đọc danh sách "tiền ra/vào pot" của CoinGecko, đối chiếu với sổ cái công khai của Solana, áp các luật đã công bố rồi đăng cảnh báo. (4) Tripwire **không** làm gì: không đoán động cơ, không theo thời gian thực, không xem mọi coin (link sang /limits). (5) Ví dụ thật PQC, có link sang alert. |
| **Glossary** (P1; nên là drawer dùng chung, kèm anchor /glossary) | Định nghĩa mỗi thuật ngữ một lần, dùng lại ở mọi trang | Bảng ở mục 5. Ở mỗi trang, chữ nào xuất hiện lần đầu thì gạch chân chấm và mở được tooltip. |
| **/check được làm lại thành "Is my coin affected?"** (P0, không cần route mới) | Trả lời câu "tôi có nên dùng nó tuần sau không" | Ô nhập luôn hiện sẵn khi tải trang (hiện chỉ là skeleton). Cho tìm theo **tên hoặc ticker** trong danh sách đang theo dõi. Hướng dẫn 3 bước "lấy coin ID trong Phantom". Đưa ra **kết luận bằng một câu, có màu** trước các ô số liệu. Phần dành cho bot chuyển xuống mục "For developers and bots". |

Không cần trang mới nào khác. /policy, /limits và /sources chỉ cần thêm một câu mở đầu và đổi chữ.

---

## 3. Component mới hoặc cần sửa

1. **StoryStrip (mới, P0).** Trang chủ, đầu mỗi /alert và đầu /pool. Có 3 ô:
   - **Before · 07:16:** "PQC launched. Its pot held 253 SOL (≈ $16,982)."
   - **What happened · 07:51, 35 min later:** "The same wallet that created the pot took out >99.9% in one transaction."
   - **After:** "PQC price: $0.0000455 → $0.00000000027 (−99.999%). Almost nothing left in this pot to sell into."

   Mọi số đều mở receipt (e9, e10, e39, e51). Lý do nên làm: người đọc nắm được bối cảnh, xung đột và hậu quả mà không cần biết một thuật ngữ nào.

2. **FactChips trên thẻ feed và header alert (mới, P0).** Ba chip: `Creator took it out`, `Pot lived 35 min`, `Price −99.99%`. Sau đó nhóm feed theo các chip này, ví dụ tiêu đề nhóm *"N of 52: the wallet that created the pot emptied it"* (N tính từ dữ liệu thật). Lý do: hiện 50/52 thẻ đều CRITICAL và 20/20 đều BACKFILLED, nên thẻ nào nhìn cũng như nhau. Các chip tạo ra sự khác biệt giữa các thẻ.

3. **BigNumber đổi thứ bậc (sửa, P0).** Dòng chính: *"$16,982 taken out — essentially all of it."* Dòng phụ, chữ nhỏ: *"253.32 SOL (Solana's currency, ≈ $67 each) · >99.9% of the pool's SOL side."* Bỏ số SOL có 4 chữ số thập phân khỏi tiêu đề, chỉ giữ trong receipt.

4. **Thanh "Money left to sell into" (mới, P1).** Một thanh co từ $16,982 xuống ≈ $0. Đây là thước đo cố định giúp "99.9%" thành thứ người đọc cảm được.

5. **Biểu đồ 24 giờ trên trang chủ (sửa, P0).**
   - **Sửa hình dạng:** đường hiện tại có khía chữ V rồi bật lên lại, khiến người đọc hiểu là "đã hồi phục", tức là ngược với sự thật. Cần vẽ dạng bậc thang đi xuống rồi đi ngang.
   - **Đặt kết luận làm tiêu đề:** *"In the last 24 hours, 43 of the 107 busiest new pots were emptied."* Phương án thay thế là **unit chart gồm 107 chấm, tô 43 chấm**.
   - **Thêm chú thích:** ghi trực tiếp tên 3 vụ lớn nhất, chạm vào đường nào cũng hiện tên coin, và một chú thích "this drop = the pot was emptied".
   - **Sửa nhãn và vùng tô:** gắn nhãn "Tripwire started watching 04:52 UTC" vào đúng vạch đánh dấu (hiện nhãn nằm giữa trục, còn vạch ở khoảng 87% bề ngang). Tô đậm hơn vùng "before we watched".

6. **Cliff chart trên alert và pool (sửa, P0).** Trục x bắt đầu từ lúc **pool được tạo** (07:16 thay vì 07:36/07:43). Gắn 3 nhãn trực tiếp: "Created by FQbs…h617 · 07:16", "Same wallet takes >99.9% · 07:51", "Nothing put back since". Thêm đường giá coin mờ phía sau, dùng candle đã fetch sẵn. Trên /check, cắt cửa sổ còn ±1 giờ quanh sự kiện, thay vì 24 giờ.

7. **Hai lớp "The story" / "The proof" (sửa, P0, áp cho /alert, /run, /pool).**
   - **Lớp 1 (mở sẵn):** StoryStrip, mục "What happened" 3 câu (mã e49/e53 đổi thành chip số mũ nhỏ), nút Verify, và hộp "What this means if you hold it".
   - **Lớp 2 (thu gọn), tiêu đề "The proof — for auditors and developers":** rules, CoinGecko vs chain, On Solana, Case, 62 dòng evidence, narrator/template/number-lock, JSON pointer.

8. **Hộp "What this means if you hold this coin" (mới, P0).** Chỉ nêu sự thật, không khuyên đầu tư:
   *"This pot now holds almost no SOL, so selling here returns close to nothing. Other pools for this coin, if any, are not covered here. Tripwire does not give financial advice."*

9. **CheckVerdict (mới, P0).** Một câu kết luận theo kiểu đèn giao thông, đặt trước các ô số liệu:
   - **Đỏ:** *"In the last 24 h, the wallet that created this coin's pot took out almost all of it ($16,982). Price −99.99%."*
   - **Xám:** *"We don't watch this coin. No record does NOT mean it is safe."*

10. **RunStatusLine (sửa, P0).** Một câu đứng trước 4 ô: *"Running on its own. Last check 07:37 UTC (3 lookups to retry), next 08:07. N of the last N checks ran on schedule; median catch time X min."* Chỉ dùng được sau khi các vận hành thật đã được sửa (mục 6).

11. **GlossaryTerm và drawer (mới, P1).** Chữ gạch chân chấm. Tooltip hiện định nghĩa đời thường trước, thuật ngữ chuyên môn sau.

12. **ReceiptPopover (sửa, P1).** Dòng đầu là một câu bình thường (ví dụ *"Where this comes from: CoinGecko's list of the busiest pools, checked hourly"*), sau đó mới đến endpoint, JSON pointer và sha256.

13. **Thời gian tương đối (sửa, P1).** Hiển thị "14 min ago" trước, rê chuột mới hiện giờ địa phương. Receipt vẫn giữ UTC.

14. **Khối "Get alerts" (mới, P1).** Đưa RSS/JSON từ footer lên khu vực đầu trang. Nếu kịp thì thêm kênh Telegram/X. Đi kèm câu "Before you buy, paste the coin here".

---

## 4. Đổi chữ (giữ tiếng Anh vì site là tiếng Anh)

| Chỗ | Chữ hiện tại (đúng nguyên văn) | Chữ đề xuất |
|---|---|---|
| Banner | "Rules frozen in policy v1 · every number opens its receipt · each run is hash-chained · what it cannot see" | "Fixed public rules · every number links to its source · records can't be edited later · what it cannot see" (tooltip: "policy v1 · hash-chained") |
| Hero H1 | "When liquidity leaves a new Solana token's pool, this line trips." | H1: "When the money behind a new coin is pulled out, people holding it are left with almost nothing to sell into." Câu cũ giữ làm dòng phụ. |
| Hero đoạn | "Tripwire is an unattended agent. Scheduled every 15 minutes, it reads CoinGecko's liquidity events for … PumpSwap and Meteora DAMM v2 pools" | "A program that runs on its own every 15 minutes, with no one pressing a button. It watches the 107 busiest trading pots on two Solana exchanges (PumpSwap, Meteora), using CoinGecko data." |
| Thẻ hero/feed | ">99.9% of the pool's SOL withdrawn in one transaction · 253.3228 SOL ($16,982)" | "$16,982 taken out — essentially all of it, in one transaction." Dòng 2: "253.32 SOL · >99.9% of the pot's SOL side" |
| Nhãn | "BACKFILLED" | "Found on first look" (tooltip: "happened before Tripwire started watching this pool · backfilled") |
| Nút | "Verify in your browser · Re-hashes the stored evidence here, without trusting this site." | Nút phụ: "Double-check it yourself". Dòng dưới: "Your browser re-downloads the original records and proves nobody edited them." Kết quả: "Records unchanged since 07:52 UTC." |
| Nút chính | "Open the alert" | "See what happened" |
| Huy hiệu | "Checked on Solana · tx 3pSt…MpKT" | "Confirmed on Solana's public ledger · transfer ID 3pSt…MpKT" |
| Miễn trừ | "A removal of liquidity is not proof of wrongdoing." | "Taking money out is not proof of wrongdoing. Sometimes it is routine (moving to another exchange). We show what happened, not why." Đặt **sau** sự thật, không đặt trước. |
| /check | "A removal of liquidity is not proof of wrongdoing, and no record is not a clean bill." | "…No record does NOT mean the coin is safe: we only watch 107 pools." |
| /check H1 + đoạn | "Has liquidity left this token's pools?" / "Paste a token's mint address…" | "Has money been pulled out of this coin's pots?" / "Paste the coin's ID (in Phantom: tap the coin → copy address), or type its name." |
| /check eyebrow | "Solana Action · read-only" | "Read-only · nothing to sign, nothing to connect". Chữ "Solana Action" chuyển xuống mục cho dev. |
| /check ô số | "Open cases 1" | "Still being followed: 1" |
| Biểu đồ 24h | "Each hairline is one pool. A notch is a removal; the deeper it cuts, the more of the pool's SOL or USDC side left in that transaction." | Tiêu đề: "43 of the 107 busiest new pots were emptied in the last 24 hours." Chú giải: "Each line is one pot. A step down = money taken out; the deeper, the more." |
| Heartbeat | "Is it running?" + các ô "Degraded / n/a, not counted / Pending" | Một câu: "Running on its own. Last check …, next …" Các ô chuyển thành chi tiết. |
| Anchor (4 cách nói khác nhau) | "has not landed yet" / "Solana anchoring has not started (agent wallet not funded)." / "send failed: RPC … simulation failed" / "not called" | Dùng một câu duy nhất ở mọi nơi: "Not yet stamped on Solana's public ledger: the agent's wallet needs a few cents of SOL for the fee." Tốt nhất là nạp tiền cho ví để câu này không còn cần. |
| /run lỗi | "No errors recorded." (bên cạnh bảng có getTransaction 7 errors, 6 429s) | "7 lookups failed because the free public server was busy (code 429); retried next run." |
| /runs | "Watchdog: quiet. Last healthy run…" (trong khi run đó bị gắn Degraded) | "Last completed run …" Dùng cùng một từ với heartbeat. |
| Alert | "What happened, in words" | "What happened". Đoạn kỹ thuật chuyển xuống "Technical version". |
| Alert narrator | "narrator: deepseek (deepseek-flash) · number lock · template alert.long.v1" | "Worded by an AI. Every number is filled in by code from the records and the AI cannot change it." Tên model và template để trong tooltip. |
| Alert gate | "vaultDeltaTolerance", "blockTimeToleranceSec", "tx_from_address" | "Amounts match within 0.5%", "Times match within 2 minutes", "Sent by". Tên biến đưa vào receipt. |
| Alert gấp đôi | "Value in USD (both sides) $33,998 · 2 × $16,982" | Thêm dòng: "CoinGecko counts both halves of the pot (SOL + the coin), so its figure is about twice the SOL side." |
| Alert Case | "The case · NO RE-ALERT BEFORE …" | "Follow-up: we keep watching this wallet and pot for 3 days and alert again only if it gets worse." |
| Pool header | "watched as rank 71 on page 4 of CoinGecko's busiest pools · … 1 removals" | "#71 of the 107 busiest pools by 24 h trading · Created 07:16 by FQbs…h617 · emptied by the same wallet at 07:51 · 1 removal" |
| Pool tên | "NAME (COINGECKO, UNTRUSTED TEXT)" | "Name as typed by its creator (anyone can name a coin anything; 'OpenAI / SOL' has nothing to do with OpenAI)" |
| /policy | "A flag on the kink, never the kink itself. Shape carries the level, so it reads without colour." | Xóa câu này. Thay bằng bảng "What each level means if you hold the coin": NOTICE = a big part of the pot was taken · WARNING = most of it · CRITICAL = the pot is basically empty. |
| /policy công thức | "Compounded share = 100 × (1 − the product of (1 − each share))…" | Trước công thức, thêm: "Example: 50% taken, then 50% of what's left = 75% gone in total." Công thức giữ nguyên bên dưới. |
| /sources mở đầu | (chưa có) | "This page is for people who want to audit every number." |

---

## 5. Từ điển thuật ngữ

| Thuật ngữ | Định nghĩa 1 dòng (tiếng Anh, dùng trên site) | So sánh đời thường (gợi ý minh họa) |
|---|---|---|
| Token / coin | A digital asset anyone can create on Solana in minutes. | Phiếu ăn tự in: ai cũng in được, và nó chỉ có giá khi có người chịu mua. |
| SOL | Solana's own currency (≈ $67 at the time of this alert). | Tiền "gốc" của chợ, giống đồng VND trong chợ Việt. |
| Pool | A shared pot holding a coin and SOL, which people trade against. | Ngăn kéo tiền của quầy đổi tiền. |
| Liquidity | The money in that pot, available to buy your coin back. | Số tiền mặt đang có trong ngăn kéo. |
| Liquidity removal | Someone takes money out of the pot. | Chủ quầy rút tiền mặt khỏi ngăn kéo. |
| Quote side / SOL side | The SOL half of the pot, the half that pays sellers. | Phần tiền mặt, khác với phần hàng hóa. |
| LP (liquidity provider) | Whoever put money into the pot. | Người góp vốn cho quầy. |
| Wallet / address | An account on Solana, identified by a code, not a name. | Số tài khoản không ghi tên chủ. |
| Pool creator | The wallet that set up the pot. | Người mở quầy. |
| Transaction (tx) / signature | One recorded transfer, with a unique ID. | Mã giao dịch chuyển khoản. |
| Mint address | The coin's unique ID on Solana. | Mã vạch của sản phẩm. |
| Solana / blockchain | A public ledger anyone can read but no one can edit after the fact. | Sổ cái công khai đóng dấu giáp lai. |
| PumpSwap, Meteora | Two exchanges on Solana where new coins trade. | Hai khu chợ. |
| Slot | Solana's clock tick (about 0.4 s). | Số thứ tự trang trong sổ cái. |
| Backfilled | Found on Tripwire's first look, before it was watching that pool. | Phát hiện khi lật lại sổ cũ. |
| Hash / hash-chained | A fingerprint of a record; each run includes the previous run's fingerprint. | Dấu vân tay; dấu giáp lai nối các trang sổ. |
| Anchor (Memo) | Writing that fingerprint onto Solana so it can't be quietly changed. | Gửi bản sao có công chứng vào kho công cộng. |
| Receipt / evidence | Where a number came from: source, time, exact field. | Hóa đơn gốc đi kèm từng con số. |
| Case | A follow-up file: Tripwire keeps watching for 3 days. | Hồ sơ theo dõi. |
| NOTICE / WARNING / CRITICAL | How much of the pot was taken: a lot / most / basically all. | Đèn vàng / cam / đỏ. |
| Agent (unattended) | A program that runs by itself on a schedule. | Máy chấm công tự chạy, không cần người bấm. |
| Rate limit (429) | The free public server was busy and refused for now. | Tổng đài báo bận, gọi lại sau. |

---

## 6. Ưu tiên

**P0: bắt buộc trước khi quay video demo**

| Việc | Công sức |
|---|---|
| **Vận hành thật.** Cho cron chạy tự động 24–48 giờ (hiện 10/12 slot bị missed và cả 2 run đều "started by hand"). Nạp vài cent SOL cho ví để anchor được ghi lên chain. Có ít nhất 1 alert live (không backfilled) đo được latency. Không có chữ nào cứu được câu hỏi của track "does it act reliably on its own?" nếu thiếu việc này. | M (vận hành + theo dõi) |
| **Sửa các mâu thuẫn số liệu.** Alert và case ghi 07:50 trong khi removal xảy ra lúc 07:51: phải đóng dấu bằng thời điểm quyết định, hoặc gọi đúng tên là "run started". Removal 07:51 bị gắn "backfilled" dù watch đã bắt đầu từ 07:50. Dòng e60/e61 ghi "0 / $0" trong khi case có 1 removal. "1 removals". "No errors recorded" nằm cạnh 7 lỗi. Watchdog gọi một run Degraded là "healthy". Blink card hiện domain `tripwire-omega-beryl.vercel.app` thay vì domain chuẩn. | S–M |
| Hero mới, StoryStrip, FactChips, đổi thứ bậc BigNumber (đô la trước). | M |
| Biểu đồ 24h: vẽ dạng bậc thang, đặt kết luận làm tiêu đề, sửa nhãn và vùng tô. Cliff chart bắt đầu từ lúc tạo pool, có 3 nhãn trực tiếp. | M |
| Alert chia hai lớp "The story" / "The proof", thêm hộp "What this means if you hold this coin". | M |
| /check: ô nhập hiện ngay khi tải trang, kết luận theo đèn giao thông, phần bot chuyển xuống dưới. | S–M |
| Đổi các chữ chính ở mục 4: banner, BACKFILLED, Verify, Checked on Solana, miễn trừ, heartbeat, câu anchor thống nhất. | S |

**P1: nên làm**

| Việc | Công sức |
|---|---|
| Glossary drawer, tooltip chữ gạch chân chấm, dòng mở đầu bằng lời thường cho ReceiptPopover. | M |
| Trang /how-it-works có hình minh họa "ngăn kéo tiền" (cũng là cảnh mở đầu của video). | M |
| /policy: bảng "what each level means for holders", ví dụ 50%+50%=75%, xóa ghi chú kiểu designer. /sources và /pool: câu mở đầu, nhãn "#71 of 107", chú thích tên coin. | S |
| Thanh "Money left to sell into", thời gian tương đối, khối "Get alerts" hiện rõ. | S–M |
| Feed nhóm theo "creator took it out" và sắp theo số đô la. | S |

**P2: nếu còn thời gian**

| Việc | Công sức |
|---|---|
| Tìm /check theo ticker hoặc tên, ảnh 3 bước "copy address in Phantom". | M |
| Kênh Telegram/X đẩy alert. | M |
| Unit chart 107 chấm, so sánh với ngày hôm trước. | S–M |
| Kiểm tra cả ví một lần: dán địa chỉ ví, đối chiếu mọi coin trong ví. | L |

**Nguyên tắc toàn vẹn, giữ ở mọi thay đổi:**
- Không dùng từ chỉ động cơ ("rug", "scam"). Chỉ nêu sự thật về hành vi, ví dụ "creator = remover, 35 min".
- Câu "taking money out is not proof of wrongdoing" luôn có mặt, đặt sau sự thật chứ không đặt trước.
- Mọi con số mới (35 phút, −99.99%, $67/SOL) đều phải có receipt.
- Luôn nói "every 15 minutes, not real-time"; không viết "catches instantly".

**Kịch bản demo 3 phút sau khi làm xong P0:**
1. **0:00–0:40:** StoryStrip của PQC.
2. **0:40–1:10:** "43 of 107 emptied in 24 h".
3. **1:10–2:00:** Mở alert, chỉ vào cliff chart có nhãn, bấm Verify để đường đứt thành đường liền, mở một receipt CoinGecko.
4. **2:00–2:40:** Vào /check, dán một coin, ra kết luận màu đỏ; nhắc đến "Get alerts".
5. **2:40–3:00:** Heartbeat "N of N on schedule, median catch X min, stamped on Solana".