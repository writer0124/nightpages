# 夜行紙頁推薦維護

日常只需改作品的 `content/published/<slug>/book.json`。以下 JSON 均為局部欄位，請保留其餘資料。書架排序仍依更新時間，推薦不會置頂。

## 更換本月推薦

把原書的 `featured` 改為 `false`，在新書設定以下欄位。橫幅和書架 HOT PICK 同步，最多一本。全部設為 `false` 即隱藏橫幅。

```json
{
  "featured": true,
  "featuredLabel": "本月推薦",
  "featuredTheme": "warm-gold",
  "featuredCategory": "香港年代愛情",
  "featuredQuote": "「如果再給一次機會，你會不會跟我走？」",
  "featuredDescription": "一九六七年，兩個男孩在香港相識。\n那時候，他們以為長大以後，便可以自己決定喜歡誰。"
}
```

配色可用 `warm-gold`、`cool-blue`、`soft-green`。封面、書名、署名、狀態、首篇及目錄由建置器取得。書架短介放在 `shelfBlurb`，目錄原有的 `storyBlurb` 和 `synopsis` 保留。沒填推薦文案時依次使用這三個欄位。

## 編輯推薦與新書

- 編輯推薦只在書架顯示。把原書的 `editorPick` 設為 `false`，新書設為 `true`。手動推薦不限時。
- 新書首次發表時一次填寫 `"newEligible": true, "firstPublishedAt": "2026-12-24"`。外站舊作匯入或無可靠首發日期時省略兩欄。停用某書的 NEW 只改 `newEligible`，保留原日期。
- 香港首發日為第 1 天。《後來還有你》於 2026-12-24 至 2027-01-22 顯示，2027-01-23 零時消失。瀏覽器根據裝置時間換算香港日曆，在載入、返回頁面及香港午夜重算，離線也有效。未到首發日不顯示。
- 優先次序為 HOT PICK、MOST READ（保留停用）、EDITOR'S PICK、NEW。每書僅一枚。手動重選會警告並按 slug 升序取第一本。同一本同時獲兩項手動推薦時只顯示 HOT PICK。剩餘合資格新書按首發日由近至遠取兩本，同日按 slug 升序。
- 未發布、私人、示範及含限制級章節的作品不參加推薦。18+ 是獨立分級，確認前不顯示封面及簡介。這是靜態網站介面限制，公開原碼並不保密。

## 全站開關

在 `data/authors.json` 的 `site.recommendations` 修改相應的 `enabled`。以下示例只停用 NEW。

```json
{
  "enabled": true,
  "hotPick": { "enabled": true, "maxBooks": 1 },
  "newRelease": { "enabled": false, "durationDays": 30, "maxBooks": 2 },
  "editorPick": { "enabled": true, "maxBooks": 1 },
  "mostRead": { "enabled": false, "windowDays": 30, "maxBooks": 1 }
}
```

最外層設為 `false` 即隱藏全部推薦，保留作品設定及書架。MOST READ 尚未接入統計，改為 true 仍不啟用。

## 更新及發布

日常連載只加入章節，沿用遠端最新的書籍資料。若外部工具會重新產生 book.json，先輸出至另一個檔案，再以以下指令合併。合併只適用於相同 slug，會保留現有推薦、短介及首發欄位。新書的編輯設定直接寫在首次建立的 book.json。

```sh
python tools/update_book.py content/published/a-lifetime-away/book.json regenerated.json
python -m unittest discover -s tests
node tests/test_new_release.js
python build.py --release
python tools/verify_release.py
```

驗證結果應顯示 `publicBase` 為 `https://writer0124.github.io/nightpages/`、`basePath` 為 `/nightpages/`。如使用舊副本，按 [README 的正式站參數](../README.md#核對正式網址及搜尋設定) 明確指定新網址再建置及驗證。

核對差異後提交到 main，在 GitHub Actions 手動執行 **Publish 夜行紙頁 (manual)**，檢查部署、[正式首頁](https://writer0124.github.io/nightpages/) 及受影響的作品頁。一般換書和調整開關需要重新發布，NEW 自動到期不需要。回復時使用 `git revert <提交編號>` 建立反向提交，再驗證及發布。保留後續已上架的章節。
