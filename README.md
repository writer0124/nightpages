# 夜行紙頁

[夜行紙頁](https://nightpages.hk/) 收錄老王與方傑的作品。網站使用 Python 標準函式庫建置，由 GitHub Pages 發布至自訂網域 `nightpages.hk`。

[首頁推薦、書架短介、新書日期及發布指引](docs/book-recommendations.md)

正式站使用根路徑 `/`。分享作品請直接用 `https://nightpages.hk/books/<book-slug>/index.html`，章節用 `https://nightpages.hk/books/<book-slug>/<chapter-slug>/index.html`。舊書籤會自動轉址，新連結請勿加上 `/nightpages/`。

目前九書382篇：後來還有你40、成為我們之前84、習慣離開60、不必變成另一個人62、一生之遙23、各自回家1、有誰共鳴・續90、其18+分支10、有誰共鳴・再續目前1–12章。八書372篇可直接閱讀；18+分支公開書名及指定的警告版封面，簡介／目錄／正文需同分頁年齡確認。搜尋引擎可收錄獨立封面頁及封面圖，分支目錄與章節頁標示 noindex。這是靜態自我聲明，不是身份或存取驗證，公開repo及HTML中仍可讀取已公開的成人內容。

首頁可依書名、作者或類別搜尋。「今晚讀甚麼」沿用書架條件，按可讀時間和本機進度選書。分享書卡使用 Kazuhiko Arase 的 MIT 授權 `qrcode-generator` 2.0.4，本地程式在 `src/assets/library.qrcode.js`，以 `src/assets/masthead.webp` 和 `src/assets/vignettes/` 的窗景合成圖像。我的書單可匯出、匯入 JSON 備份，連載提供 RSS 和 `.ics` 行事曆檔。手機第一次連線開啟已公開的章節後，可離線重開該章與目錄；如需全書，請在目錄按「離線儲存」。

## 更新原碼與發布

從 `writer0124/nightpages` 的最新 `main` 開始，先按下方指令在本機建置及驗證。提交改動後，仍須手動啟動發布流程才會更新正式網站。

### 使用 GitHub Desktop

1. 用 GitHub Desktop 登入自己的帳戶，複製或同步 `writer0124/nightpages`，選擇 `main` 分支。
2. 如使用 ZIP，先解壓，只合併這次要更新的檔案。避免以舊副本覆蓋新的建置設定、工作流程或其他作品。確認根目錄直接有 `build.py`、`src`、`content`、`data` 及 `.github/workflows/pages.yml`。
3. 檢查變更、Commit 及 Push。生成目錄、單檔預覽及未公開原稿均留在本機。

### 使用 GitHub 網頁上傳

在 GitHub 開啟對應目錄，用 **Add file → Upload files** 上傳已核對的變更。章檔放在 `content/published/<book-slug>/`，並保留現有的 `.github/workflows/pages.yml`、`.gitignore` 及 `.gitattributes`。提交前核對每個檔案的位置，避免覆蓋近期更新。[GitHub 上傳檔案說明及限制](https://docs.github.com/en/repositories/working-with-files/managing-files/adding-a-file-to-a-repository)

### 只在你明確執行時發布

1. Repo的Settings → Pages → Build and deployment → Source，選 **GitHub Actions**。
2. Actions → **Publish 夜行紙頁 (manual)** → Run workflow，選main，再按Run workflow。
3. 等 build、deploy 都成功後，打開 [正式首頁](https://nightpages.hk/) 和受影響的作品或章節，核對內容及網址。檢查 [robots.txt](https://nightpages.hk/robots.txt) 指向 [網站地圖](https://nightpages.hk/sitemap.xml)。

工作流程只接受 `workflow_dispatch`。提交原碼或開設 PR 不會自動部署。每次更新網站都要執行一次發布流程。[GitHub Pages 工作流程說明](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

## 私人造訪統計

正式網站 `https://nightpages.hk/` 使用 [GoatCounter 私人報表](https://nightpages.goatcounter.com/) 查看流量、熱門作品／章節和來源網域。逐筆瀏覽紀錄保持關閉，網站不顯示公開計數器。統計中舊站路徑以 `/nightpages/` 開頭，新站首頁為 `/`，作品和章節則在 `/books/` 下。

符合該次建置的公開 HTTPS 來源及路徑範圍的 `--release` 公開頁預設啟用統計，傳送固定頁面路徑、標題及外站來源網域。讀者可在頁尾停用或重新啟用，選擇存於目前瀏覽器。仍存有舊版停用紀錄的瀏覽器會維持停用。較早版本已刪除的撤回紀錄無法辨識，該瀏覽器會套用目前預設，可在頁尾重新停用。全球私隱控制訊號（GPC）優先。18+ 目錄與章節在年齡確認前後均停用統計。[官方計數介面](https://www.goatcounter.com/help/pixel)、[私隱說明](https://www.goatcounter.com/help/privacy)。

本機、單檔預覽及離線提示頁不統計。離線造訪不補送，服務被擋亦不影響閱讀。GoatCounter 按工作階段合併同一路徑的重複造訪。報表呈現造訪次數。[訪次說明](https://www.goatcounter.com/help/sessions)。

如要全站停用統計，將 `build.py` 的 `GOATCOUNTER_ENDPOINT` 設為空字串，重建並手動發布。此公開接收網址無需 API 密鑰。

## 本機試跑及維護

使用 Python 3.10 或以上版本。GitHub Actions 使用 3.12。本機預設公開基址是 `https://nightpages.hk/`，預覽與驗證都使用根路徑 `/`。

```sh
python build.py --release
python tools/verify_release.py
python serve.py --release
```

本機開啟 `http://127.0.0.1:8766/`。伺服器只綁定 127.0.0.1，只提供生成頁面，按 Ctrl+C 停止。正式發布只上傳 `dist-release/`。額外產生的 `preview-release.html` 供單檔比較。若只需私人預覽，可執行 `python build.py` 和 `python serve.py`。

### 核對正式網址及搜尋設定

上述預設指令等同於 [Pages 工作流程](.github/workflows/pages.yml) 明確指定的建置和驗證參數。驗證結果應包含 `"publicBase": "https://nightpages.hk/"` 和 `"basePath": "/"`。

```sh
python build.py --release --public-base https://nightpages.hk/
python tools/verify_release.py --base-path / --public-base https://nightpages.hk/
```

正式建置會把新網址用於 canonical、分享書卡、QR 碼、RSS、行事曆及網站地圖，並產生 `robots.txt`、Google 驗證標記及 IndexNow 驗證檔。驗證器會檢查網址與驗證資料是否吻合。每次正式建置會替換本機 `dist-release/` 和 `preview-release.html`。

根網域首頁的 `WebSite` 結構化資料使用「夜行紙頁」和英文別名「Night Pages」。可分享的章節會把已通過簡介檢查的 `summary` 同時用於搜尋描述和 Open Graph 預覽。序幕、獨立短篇或沒有合適摘要的章節沿用書架簡介。搜尋引擎和社交平台會自行決定顯示內容。

在正式書架上按 18+ 警告封面圖可開啟獨立封面頁。書名及閱讀按鈕仍通往年齡確認，目錄與章節不加入網站地圖或分享摘要。單檔和私人預覽沿用年齡確認入口。

### 舊連結與讀者資料

舊站 `https://writer0124.github.io/nightpages/` 的連結會以 301 轉到新站對應頁面。只有重現舊站時，才在建置和驗證兩步同時指定舊 `--public-base`，並在驗證和預覽指定 `--base-path nightpages`。建議在獨立副本測試，避免替換正式輸出。`--public-base` 也接受 Unicode 主機名並轉為 ASCII（Punycode）。

舊網域根頁 [作品書單](https://writer0124.github.io/) 由獨立的 `writer0124/writer0124.github.io` 儲存庫維護。新增、改名或撤下作品時，同步核對書單及各作品入口。一般連載更新毋須改動書單。

書單與閱讀位置按網站分開儲存。若仍能進入舊版，先到「我的書單 → 備份與恢復 → 下載備份」。在新站同一位置選「選取備份檔案」，核對 JSON 內容後按「確認合併」。備份涵蓋公開作品的想讀、追蹤和閱讀位置。已有備份可以直接匯入。離線作品需在新站重新儲存，閱讀設定與統計偏好也要重新選擇。原有行事曆提醒仍保留當時的作品網址。

### 作品維護

公開原碼只含本站目前已確認382篇、九封面、署名、程式、圖示及獨立驗證器；不含完整96章來源、原Word／TXT、歷史audit／個人來源路徑或本機測試歷史。原稿／核對資料應另外保存。

新增章節：在 `content/published/<書籍slug>/` 加一個Markdown，沿用現有front matter格式，明確填固定slug、正整數order／chapterNumber、原title、updatedAt、published:true、isDemo:false及ageRestricted。摘要summary可選。slug不跟隨改題變更，重複slug／章號／排序會報錯；重建自動更新目錄、最近更新及前後章。未發表或不擬公開的稿件不要放入這個公共repo，.gitignore不是保護。

書籍由book.json維護，作者獨立由data/authors.json管理。目前有誰共鳴・再續只收錄前12章，新增之前仍需逐章確認公開範圍。不要直接放入完整來源檔。`.gitattributes`保留章節原bytes（包括CRLF），程式與工作流程則使用LF。

閱讀設定、日夜模式、段落書籤／上次讀到／已讀存於讀者瀏覽器；朗讀使用本機中文聲音，開啟章節時不會自動播放。若有下一章，本章朗讀完畢時會詢問是否繼續。選「是，繼續朗讀」會以相同的聲音和速度從下一章開頭朗讀，選「否，留在本章」則停止並留在原頁。末章或單篇作品不會詢問。未起播時沒有浮動控制；確認播放後提供固定底部同一行「暫停／繼續」、「選段」、速度及「結束」。兩處速度選單同步，瀏覽器會記住上次選擇的朗讀速度，換章或重新開啟後仍會沿用。播放中換速度會以新速度重讀當前短句，暫停時換速度仍保持暫停。選段以編號及段落文字開頭的原生選單操作，再按「從這段朗讀」才開始，不攔截正文點擊；明確選段時定位該段，正常播放不自動捲動，當前段落淡淡標示。暫停保留控制，離頁／切章／年齡撤回移除，返回不自動恢復。跳過未聽段落不會因音訊結束而標為已讀。多頁PWA可由讀者明確儲存整本供離線閱讀，快取可能被系統回收；單檔不註冊PWA。社交討論貼文網址可逐書填discussionLinks，沒有網址便不顯示，不代發貼文。

驗證器依目前可發布的內容自動計算路由及資源，未來加章不用手改頁數常數。它檢查 release、年齡確認、封面、內部連結／章節錨點、manifest／Service Worker、公開網址及本機根路徑和指定子路徑的 HTTP 與 MIME。它只使用 Python 標準函式庫及公開內容。

封面使用預先壓縮的 WebP。`book.json` 的 `coverImage` 指定 384 px 版本，`coverThumbnail` 指定 192 px 版本；手機與書架用縮圖，桌面較大的作品／續讀封面用 384 px。原始大圖另外保存；Python 建置直接複製這兩份本機檔案，毋須安裝圖片套件。新增封面亦可沿用 PNG／JPEG，未填縮圖時使用 `coverImage`。
