# 夜行紙頁

[首頁推薦、書架短介、新書日期及發布指引](docs/book-recommendations.md)


老王與方傑的作品閱讀站。Python標準函式庫建置、無外部套件；原碼可用於GitHub Pages專案網址，未設定自訂域名。

目前九書377篇：後來還有你40、成為我們之前84、習慣離開60、不必變成另一個人62、一生之遙19、各自回家1、有誰共鳴・續90、其18+分支10、有誰共鳴・再續目前1–11章。八書367篇可直接閱讀；18+分支公開書名及指定的警告版封面，簡介／目錄／正文需同分頁年齡確認。搜尋引擎可收錄獨立封面頁及封面圖，分支目錄與章節頁標示 noindex。這是靜態自我聲明，不是身份或存取驗證，公開repo及HTML中仍可讀取已公開的成人內容。

## 你自行上傳與發布

本包是已發布網站的更新原碼，正式站為 https://writer0124.github.io/nightpages/ 。上傳更新後仍須手動執行發布流程。不要把ZIP本身當成網站內容上傳，也不要再包一層資料夾。

### 建議：GitHub Desktop

1. 先解壓ZIP。用GitHub Desktop登入你自己的帳戶，Clone現有的 `writer0124/nightpages`，選擇main分支。
2. 把解壓後的**內容**複製到clone根目錄，包含 `.github`、`.gitignore`、`.gitattributes`；覆蓋原README。確認根目錄直接有build.py、src、content、data，工作流程位置精確為 `.github/workflows/pages.yml`。
3. 自行檢查變更、Commit及Push。這些步驟由你操作，本包不會自行上傳。

### 也可用GitHub網頁上傳

[官方限制](https://docs.github.com/en/repositories/working-with-files/managing-files/adding-a-file-to-a-repository)：網頁每次最多100個檔案，每個檔案小於25MiB；本包每檔均符合大小限制。

- 先在repo根目錄上傳build.py、serve.py、README、兩個.git檔，以及src、data、tools資料夾，保留原有結構。不要一次上傳整個content（超過100檔）。
- 在GitHub以Add file → Create new file建立 `content/published/.keep` 並提交，以建立路徑；進入 `content/published/` 後，每次上傳一個**完整具名書籍資料夾**（最大91檔），例如who-resonates-sequel；共九個資料夾。完成後可刪除.keep。每次都確認沒有把章檔直接散放在published根目錄。
- 瀏覽器可能漏掉隱藏的.github；確認repo中確實有 `.github/workflows/pages.yml`。若漏掉，用Add file → Create new file輸入此完整路徑，把解壓包內同名YAML內容貼上並提交。兩個.git檔也要保留，避免稿件CRLF被Git改動。

### 只在你明確執行時發布

1. Repo的Settings → Pages → Build and deployment → Source，選 **GitHub Actions**。
2. Actions → **Publish 夜行紙頁 (manual)** → Run workflow，選main，再按Run workflow。
3. 等build、deploy都綠燈後開啟該次工作流程提供的網址。正式專案網址為 `https://writer0124.github.io/nightpages/`。

工作流程只有workflow_dispatch手動觸發，沒有push、PR或排程自動發布。即使日後上傳新章，也須再由你手動Run workflow才更新網站。[GitHub Pages官方工作流程說明](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。

## 私人造訪統計

正式網站 `https://writer0124.github.io/nightpages/` 使用 GoatCounter。登入 <https://nightpages.goatcounter.com/> 查看流量、熱門作品／章節和來源網域；報表保持私人、逐筆瀏覽紀錄保持關閉，網站不顯示公開計數器。首次發布前在 GoatCounter 設定核對報表權限。

統計只在 `--release` 多頁輸出的指定 HTTPS 主機及 `/nightpages/` 範圍執行。只傳固定頁面路徑、頁面標題及外部來源網域；不傳網址查詢參數／錨點、完整來源網址、書籤、已讀標記、閱讀位置、正文或點擊事件。18+ 頁面的統計標題保持「18+ 年齡確認」，造訪不代表已確認年齡或讀完。瀏覽器／系統資訊由一般 HTTP 請求處理，不另送螢幕尺寸或讀者識別碼。[官方計數介面](https://www.goatcounter.com/help/pixel)、[私隱說明](https://www.goatcounter.com/help/privacy)。

本機、單檔預覽及離線提示頁不統計；離線造訪不補送，服務被擋亦不影響閱讀。數據由啟用後開始，依 GoatCounter Sessions 規則合併同工作階段重複到訪同一路徑，不是精確人數或完讀率。[訪次說明](https://www.goatcounter.com/help/sessions)。

停用：將 `build.py` 的 `GOATCOUNTER_ENDPOINT` 設為空字串，重建並手動發布。這只是公開接收統計的網址，無需 API 密鑰。日後換域名／專案路徑，須同步更新 `src/assets/goatcounter.js` 的正式主機及 base 白名單。統計放在更新的共用 app.js，保留章節 HTML bytes，使 PWA 升級時可沿用已下載章節。

## 本機試跑及維護

Python 3.10以上；CI使用3.12。

```sh
python build.py --release
python tools/verify_release.py
python serve.py --release --base-path nightpages
```

本機開啟 `http://127.0.0.1:8766/nightpages/`，或根路徑 `/`。server只綁127.0.0.1、只提供生成頁面；不提供原碼／作者設定。Ctrl+C停止。多頁dist-release是正式網址來源；額外產生的preview-release.html供單檔比較，不會上傳Pages artifact。

公開原碼只含本站目前已確認377篇、九封面、署名、程式、圖示及獨立驗證器；不含完整96章來源、原Word／TXT、歷史audit／個人來源路徑或本機測試歷史。原稿／核對資料應另外保存。

新增章節：在 `content/published/<書籍slug>/` 加一個Markdown，沿用現有front matter格式，明確填固定slug、正整數order／chapterNumber、原title、updatedAt、published:true、isDemo:false及ageRestricted。摘要summary可選。slug不跟隨改題變更，重複slug／章號／排序會報錯；重建自動更新目錄、最近更新及前後章。未發表或不擬公開的稿件不要放入這個公共repo，.gitignore不是保護。

書籍由book.json維護，作者獨立由data/authors.json管理。目前有誰共鳴・再續只收錄前10章，新增之前仍需逐章確認公開範圍。不要直接放入完整來源檔。`.gitattributes`保留章節原bytes（包括CRLF），程式與工作流程則使用LF。

閱讀設定、日夜模式、段落書籤／上次讀到／已讀存於讀者瀏覽器；朗讀使用本機中文聲音，開啟章節時不會自動播放。若有下一章，本章朗讀完畢時會詢問是否繼續。選「是，繼續朗讀」會以相同的聲音和速度從下一章開頭朗讀，選「否，留在本章」則停止並留在原頁。末章或單篇作品不會詢問。未起播時沒有浮動控制；確認播放後提供固定底部同一行「暫停／繼續」、「選段」、速度及「結束」。兩處速度選單同步，瀏覽器會記住上次選擇的朗讀速度，換章或重新開啟後仍會沿用。播放中換速度會以新速度重讀當前短句，暫停時換速度仍保持暫停。選段以編號及段落文字開頭的原生選單操作，再按「從這段朗讀」才開始，不攔截正文點擊；明確選段時定位該段，正常播放不自動捲動，當前段落淡淡標示。暫停保留控制，離頁／切章／年齡撤回移除，返回不自動恢復。跳過未聽段落不會因音訊結束而標為已讀。多頁PWA可由讀者明確儲存整本供離線閱讀，快取可能被系統回收；單檔不註冊PWA。社交討論貼文網址可逐書填discussionLinks，沒有網址便不顯示，不代發貼文。

驗證器依目前eligible內容自動計算路由及資源，未來加章不用手改頁數常數。它檢查release、年齡gate、封面bytes、全部內部連結／章節錨點、manifest／SW、根路徑及/nightpages/實際HTTP與MIME，不依賴私人來源或外部Python套件。

封面使用預先壓縮的 WebP。`book.json` 的 `coverImage` 指定 384 px 版本，`coverThumbnail` 指定 192 px 版本；手機與書架用縮圖，桌面較大的作品／續讀封面用 384 px。原始大圖另外保存；Python 建置直接複製這兩份本機檔案，毋須安裝圖片套件。新增封面亦可沿用 PNG／JPEG，未填縮圖時使用 `coverImage`。
