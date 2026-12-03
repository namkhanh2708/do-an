# Website Reliability Dashboard

Dashboard theo dõi tính sẵn sàng và hiệu suất của website, xây dựng bằng React, Node.js, Express và MongoDB.

## Chạy dự án

**Yêu cầu:** Node.js 20.19+ hoặc 22.12+ và npm. MongoDB Community hoặc MongoDB Atlas là tùy chọn khi chạy thử; không có MongoDB, backend vẫn chạy ở chế độ RAM cho dữ liệu giám sát, nhưng chức năng đăng ký/đăng nhập không khả dụng.

1. Cài thư viện:

   ```powershell
   npm install
   ```

2. Tạo RSA key pair cục bộ, rồi sao chép `.env.example` thành `.env` nếu chưa có file `.env`:

   ```powershell
   node -e "const fs=require('node:fs');const crypto=require('node:crypto');fs.mkdirSync('keys',{recursive:true});const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});fs.writeFileSync('keys/private.pem',pair.privateKey,{mode:0o600});fs.writeFileSync('keys/public.pem',pair.publicKey)"
   if (-not (Test-Path .env)) { Copy-Item .env.example .env }
   ```

   Thay `JWT_ISSUER` bằng issuer ổn định của API và đặt `MONGODB_URI` trỏ tới MongoDB. Ví dụ local: `mongodb://127.0.0.1:27017/website-reliability`. Thư mục `keys/` đã được bỏ qua bởi Git; tuyệt đối không gửi hoặc commit `private.pem`. Login, refresh token và Agent credentials cần MongoDB.

   Để tạo Admin đầu tiên, đặt `ADMIN_USERNAME` và `ADMIN_PASSWORD` trong `.env` trước khi khởi động backend. Tài khoản được khởi tạo nếu username chưa tồn tại; nếu username đã được đăng ký dưới quyền User, backend sẽ dừng khởi động để tránh tự nâng quyền nhầm — hãy chọn username Admin khác. Đăng ký công khai luôn tạo tài khoản User.

3. Chạy giao diện và API:

   ```bash
   npm run dev
   ```

   Mở [http://localhost:3000](http://localhost:3000). Frontend gọi API qua `VITE_API_BASE_URL` (mặc định `/api`); Vite chuyển tiếp `/api` tới `API_PROXY_TARGET` (mặc định `http://127.0.0.1:4000`). Nếu backend chạy ở hostname/port khác, cập nhật `API_PROXY_TARGET` trong `.env`; trình duyệt vẫn chỉ gọi cùng origin `/api`, không cần hard-code địa chỉ backend.

4. Kiểm tra mã nguồn và tạo bản build:

   ```bash
   npm test
   npm run lint
   npm run build
   ```

   Chạy bản production bằng `npm start` sau khi đã build. Express phục vụ API và các tệp trong `dist`.

### Truy cập từ thiết bị khác cùng Wi-Fi

1. Kết nối máy chạy ứng dụng và thiết bị còn lại vào cùng một mạng Wi-Fi.
2. Trên máy chạy ứng dụng, mở Command Prompt và chạy `ipconfig`; lấy địa chỉ **IPv4** của bộ điều hợp Wi-Fi (thường có dạng `192.168.x.x` hoặc `10.x.x.x`).
3. Khởi chạy ứng dụng bằng `npm run dev`, rồi mở `http://<IPv4>:3000` trên thiết bị còn lại, thay `<IPv4>` bằng địa chỉ vừa tìm được.
4. Nếu không kết nối được, cho phép Node.js qua Windows Defender Firewall trên mạng **Private** hoặc tạo quy tắc cho cổng TCP `3000`. Không bật cho mạng **Public**, không chuyển tiếp cổng trên router; một số Wi-Fi có chế độ cô lập thiết bị cần được tắt mới truy cập được.

Vite và Express lắng nghe trên các giao diện mạng của máy chạy ứng dụng. Khi dùng bản production (`npm run build` rồi `npm start`), truy cập `http://<IPv4>:4000` thay vì cổng `3000`.

## Chức năng

- **Dashboard:** tổng số lượt kiểm tra, uptime theo khoảng thời gian, thời gian phản hồi trung bình, số sự cố, thời gian khôi phục trung bình, danh sách sự cố cuộn theo khoảng thời gian đang chọn và trạng thái UP/SLOW/DOWN. Mỗi lượt kiểm tra ghi nhận DOWN tạo một bản ghi và email riêng, kể cả khi website vẫn đang DOWN; khi website phục hồi, tất cả bản ghi DOWN đang mở được đánh dấu đã khôi phục. Chọn một mục để mở đúng bản ghi lịch sử; danh sách tự làm mới mỗi 30 giây.
- **Ngôn ngữ giao diện:** dùng nút EN/VN trên thanh trên cùng để đổi giữa tiếng Anh và tiếng Việt; lựa chọn được lưu trên trình duyệt. Hướng dẫn sự cố dùng các mẫu song ngữ có sẵn và được dịch cục bộ.
- **Quản lý website:** thêm, sửa, xóa URL; bật/tắt giám sát; tìm kiếm; kiểm tra thủ công; xem lịch sử từng lượt kiểm tra. Xóa website sẽ xóa cả lịch sử kiểm tra và sự cố liên quan.
- **Tự động giám sát:** kiểm tra HTTP định kỳ mỗi 1, 5 hoặc 15 phút; ghi nhận mã HTTP, độ trễ và thời điểm; phân loại DOWN khi lỗi kết nối hoặc HTTP 4xx/5xx, SLOW khi vượt ngưỡng cấu hình, các phản hồi khác là UP.
- **Monitoring Agent tùy chọn:** cài Agent trên máy chủ website để gửi RAM, CPU, Disk và heartbeat về backend qua HTTPS. Agent OFFLINE là trạng thái kết nối của Agent, không thay thế trạng thái UP/DOWN của website. RPS, số request đồng thời, tỷ lệ HTTP 4xx/5xx, thời gian phản hồi trung bình và P95 chỉ có khi tích hợp nguồn Traffic (hiện có middleware cho Express).
- **Tích hợp giám sát nội bộ:** Backend và API cho Agent, Analysis Server, tài nguyên, Log/phân tích và sự cố hệ thống vẫn được giữ; trang quản trị “Giám sát hệ thống” riêng đã được gỡ để tránh trùng lặp. Admin xem và quản lý toàn bộ tại “Nhật ký Log”; User chỉ xem ERROR/CRITICAL của website được gán và Log từ Agent/máy local được gán nếu IP LAN nằm trong allowlist.
- **Lịch sử sự cố:** lưu một bản ghi mỗi lượt kiểm tra DOWN và cập nhật trạng thái/thời điểm phục hồi cùng thời gian gián đoạn. Khi website phục hồi, các bản ghi DOWN đang mở trong đợt đó đều được đánh dấu đã khôi phục. Khi đổi tên website, tên mới cũng được cập nhật cho toàn bộ lịch sử sự cố cũ.
- **Hướng dẫn sự cố:** hệ thống tạo dấu hiệu, nguyên nhân có thể và hướng xử lý từ các quy tắc cục bộ dựa trên HTTP status, lỗi, độ trễ và lịch sử. Có mẫu riêng cho các mã phổ biến như 404, 501, 5xx, timeout và giới hạn tần suất; mã chưa có mẫu riêng dùng hướng dẫn chung. Không gửi dữ liệu kiểm tra tới dịch vụ AI bên ngoài.
- **Thông báo email:** chỉ gửi email cho website đang bật giám sát, gồm email ở mỗi lượt kiểm tra ghi nhận DOWN (kể cả sự cố đang mở), cảnh báo SLOW theo ngưỡng và email phục hồi; người nhận là tất cả Admin có Gmail cùng User đang được gán cho website. Website tạm dừng sẽ không gửi email và sự cố đang mở của website tạm dừng sẽ không được kiểm tra lại khi backend khởi động. Khi gán User vào website đang DOWN và còn bật giám sát, User đó cũng được gửi thông tin sự cố hiện tại. Admin quản lý tên đăng nhập, mật khẩu và Gmail trong trang tài khoản; không cần nhập email thủ công trên từng website. `ALERT_EMAIL` vẫn có thể dùng làm địa chỉ nhận thêm tùy chọn.
- **Báo cáo:** lọc theo website và 24 giờ/7 ngày/30 ngày, thống kê từng website và xuất CSV.
- **Phân quyền:** API dùng access JWT RS256 dạng Bearer; refresh token được băm và xoay vòng trong MongoDB, đồng thời gửi bằng cookie HttpOnly cho trình duyệt. Admin quản lý tài khoản, thay đổi role, khóa/mở khóa và xóa tài khoản. Chỉ Admin được cấu hình website hoặc kiểm tra thủ công. Trong cùng popup gán quyền, Admin có thể gán website, máy local và Agent Log; User xem website/báo cáo được gán và Log ERROR/CRITICAL của Agent/máy local được gán nếu IP LAN thuộc allowlist.
- **Tài khoản:** mật khẩu mới được băm bằng bcrypt; hash scrypt cũ được nâng cấp sang bcrypt sau lần đăng nhập thành công. Access token hết hạn mặc định sau 1 giờ; refresh token sau 30 ngày. Đăng xuất thu hồi access token hiện tại và refresh-token family. Cần cấu hình MongoDB và RSA key pair để sử dụng.
- **URL giám sát:** hỗ trợ HTTP/HTTPS công khai, localhost, IP IPv4 riêng (10/8, 172.16/12, 192.168/16) và IP Tailscale (100.64/10); kiểm tra URL chuyển hướng để tránh chuyển từ website công khai vào mạng riêng. Link local được truy cập từ máy chạy backend; chỉ thêm thiết bị/dịch vụ mà bạn có quyền giám sát.
- **Tự làm mới:** dashboard tải lại dữ liệu định kỳ mỗi 30 giây; API health báo trạng thái MongoDB và SMTP.

### Công thức tính thời gian phản hồi và uptime

- **Thời gian phản hồi mỗi lượt (ms):** `thời điểm nhận được HTTP response - thời điểm bắt đầu kiểm tra`. Thời gian này tính cả bước phân giải/kiểm tra DNS và các lần chuyển hướng, nhưng dừng khi nhận được response; không tính thời gian tải toàn bộ nội dung website. Nếu kiểm tra lỗi hoặc timeout, hệ thống vẫn ghi thời gian đã trôi qua, nhưng lượt DOWN đó không được tính vào thời gian phản hồi trung bình.
- **Thời gian phản hồi trung bình:** `tổng thời gian phản hồi của các lượt UP và SLOW có số đo / số lượt UP và SLOW có số đo`. Lượt DOWN bị loại khỏi phép tính; lượt SLOW vẫn được tính.
- **Uptime (%):** `(số lượt UP + số lượt SLOW) / tổng số lượt kiểm tra × 100`. Vì vậy, SLOW được tính là website có phản hồi; DOWN được tính là không khả dụng. Dashboard áp dụng công thức trên cho các lượt trong khoảng thời gian đang chọn; báo cáo từng website áp dụng riêng cho các lượt của website đó.

## Tra cứu mã nguồn

Bảng dưới đây dẫn tới các tệp chính theo từng chức năng để tiện xem hướng dẫn hoặc chỉnh sửa:

| Chức năng | Tệp liên quan |
| --- | --- |
| Đăng ký, đăng nhập, phiên và API tài khoản |
 [server/auth.js](./server/auth.js), 
 [src/api/auth.ts](./src/api/auth.ts), 
 [src/components/AuthScreen.tsx](./src/components/AuthScreen.tsx) |

| Phân quyền Admin/User và kiểm soát truy cập | 
[server/authorization.js](./server/authorization.js), 
[server/authorization.test.js](./server/authorization.test.js), 
[src/App.tsx](./src/App.tsx) |

| Quản lý tài khoản, role, khóa và xóa User | 
[src/views/UsersPage.tsx](./src/views/UsersPage.tsx), 
[src/api/auth.ts](./src/api/auth.ts) |

| Gán website cho User | 
[src/views/UsersPage.tsx](./src/views/UsersPage.tsx), 
[src/components/monitor-management.tsx](./src/components/monitor-management.tsx), 
[server/index.js](./server/index.js) |

| Dashboard và biểu đồ | 
[src/views/DashboardPage.tsx](./src/views/DashboardPage.tsx), 
[src/components/charts.tsx](./src/components/charts.tsx), 
[src/components/dashboard-widgets.tsx](./src/components/dashboard-widgets.tsx) |

| Quản lý website, cấu hình và email nhận cảnh báo | 
[src/views/MonitorsPage.tsx](./src/views/MonitorsPage.tsx), 
[src/components/monitor-management.tsx](./src/components/monitor-management.tsx), 
[server/index.js](./server/index.js) |

| Lịch sử sự cố và chẩn đoán | 
[src/views/IncidentsPage.tsx](./src/views/IncidentsPage.tsx), 
[server/diagnosis.js](./server/diagnosis.js), 
[server/diagnosis.test.js](./server/diagnosis.test.js) |

| Báo cáo và xuất CSV | 
[src/views/ReportsPage.tsx](./src/views/ReportsPage.tsx), 
[src/api/reports.ts](./src/api/reports.ts), 
[src/App.tsx](./src/App.tsx) |

| Cấu hình MongoDB, Admin đầu tiên và SMTP | 
[.env.example](./.env.example) |

| Kiểu dáng chung và tiện ích giao diện | 
[src/index.css](./src/index.css), 
[src/views/tailwind.ts](./src/views/tailwind.ts) |

## Cấu hình

| Biến | Mục đích |
| --- | --- |
| `MONGODB_URI` | MongoDB local/Atlas; bắt buộc cho đăng nhập và refresh token. |
| `PORT` | Cổng Express API, mặc định `4000`. |
| `JWT_ISSUER`, `JWT_AUDIENCE` | Issuer và audience kiểm tra cho JWT; đặt issuer đúng theo API đang chạy. |
| `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN` | Thời hạn access/refresh, mặc định `1h`/`30d`. |
| `JWT_PRIVATE_KEY_PATH`, `JWT_PUBLIC_KEY_PATH` | Đường dẫn RSA PEM để ký và xác minh RS256; private key không được đưa vào Git. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Tạo Admin đầu tiên nếu username chưa được đăng ký. Không dùng chung mật khẩu yếu; giữ thông tin này ngoài Git. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | Máy chủ SMTP và cổng gửi email. |
| `SMTP_USER`, `SMTP_PASS` | Tài khoản SMTP, nếu máy chủ yêu cầu xác thực. |
| `SMTP_FROM` | Địa chỉ người gửi; mặc định dùng `SMTP_USER`. |
| `ALERT_EMAIL` | Địa chỉ nhận thêm mọi cảnh báo (tùy chọn); nhiều email phân tách bằng dấu phẩy. |
| `MONITOR_LOCAL_IP_ALLOWLIST` | Danh sách CIDR IPv4 riêng được phép kiểm tra từ backend, phân tách bằng dấu phẩy. |
| `RESOURCE_METRICS_INTERVAL_SECONDS` | Chu kỳ đánh giá ngưỡng CPU/RAM/Disk, mặc định `180` giây (30–900). |
| `RESOURCE_CPU_THRESHOLD_PERCENT`, `RESOURCE_RAM_THRESHOLD_PERCENT`, `RESOURCE_DISK_THRESHOLD_PERCENT` | Ngưỡng cảnh báo tài nguyên, mặc định `95`, `90`, `95` (1–100%). |
| `ANALYSIS_SERVER_HEARTBEAT_TIMEOUT_SECONDS` | Timeout heartbeat Analysis Server, mặc định `90` giây (30–3600). |
| `API_JSON_BODY_LIMIT` | Giới hạn body JSON Express, mặc định `1mb`; mỗi entity Analysis payload tối đa 256 KB. |

### Kết nối MongoDB

Với MongoDB Community trên Windows, cài MongoDB Server và bảo đảm service đang chạy. Có thể kiểm tra bằng PowerShell:

```powershell
Get-Service MongoDB
```

Đặt URI local trong `.env`:

```dotenv
MONGODB_URI=mongodb://127.0.0.1:27017/website-reliability
```

Với MongoDB Atlas, tạo database user riêng cho ứng dụng, chỉ cho phép địa chỉ IP của máy chủ trong Network Access, rồi đặt connection string do Atlas cung cấp vào `MONGODB_URI`. Nếu mật khẩu chứa ký tự đặc biệt trong URI, hãy percent-encode các ký tự đó. Không commit `.env`, không dùng database user có quyền rộng hơn mức cần thiết.

Khởi động lại backend rồi gọi `GET /api/health`; trường `storage` cần là `mongodb`. Nếu là `memory`, kiểm tra `MONGODB_URI`, trạng thái MongoDB và log `[storage]` của backend. Ở chế độ RAM, dữ liệu mất khi backend khởi động lại và các luồng đăng nhập, refresh token cùng Agent credentials không hoạt động.

Hướng dẫn sự cố được tạo bằng quy tắc và mẫu tích hợp trong ứng dụng; việc tạo hướng dẫn và chuyển đổi tiếng Anh không gọi dịch vụ AI bên ngoài. Chức năng hướng dẫn này độc lập với việc gửi email cảnh báo.

### Gửi cảnh báo đến Gmail

Gmail không cho dùng mật khẩu đăng nhập thông thường để gửi SMTP. Bật xác minh 2 bước cho tài khoản gửi, sau đó tạo **App Password** trong Google Account → Security → App passwords. Chỉ nhập App Password vào `.env`; không gửi mật khẩu này qua chat hoặc commit lên Git.

Thêm cấu hình sau vào `.env` (thay địa chỉ và App Password bằng giá trị của bạn):

```dotenv
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-account@gmail.com
SMTP_PASS=your-16-character-app-password
SMTP_FROM=your-account@gmail.com
ALERT_EMAIL=recipient@gmail.com,team@example.com
```

Lưu lại rồi **khởi động lại backend** (`npm run dev`). Với Gmail, có thể dán App Password ở dạng chia nhóm có dấu cách; backend tự bỏ khoảng trắng trước khi xác thực SMTP. Nhập Gmail khi tạo hoặc sửa tài khoản trong trang Quản lý tài khoản. Admin đang hoạt động có Gmail sẽ nhận cảnh báo của mọi website; User đang hoạt động có Gmail chỉ nhận cảnh báo website được gán. Khi gán User vào website đang DOWN, hệ thống gửi email sự cố đang mở cho User đó. Backend gửi email ở mỗi lượt kiểm tra DOWN, bao gồm cả khi sự cố đã mở; do đó email DOWN sẽ lặp theo chu kỳ kiểm tra (1, 5 hoặc 15 phút) cho đến khi website phục hồi. Cảnh báo SLOW vẫn gửi sau mỗi 3 lượt SLOW liên tiếp và gửi email phục hồi khi website trở lại hoạt động. `ALERT_EMAIL` dùng để gửi bản sao tùy chọn ngoài danh sách người dùng. Mục “Thông báo email” ở thanh bên chỉ báo SMTP đã được cấu hình, không xác nhận máy chủ email đã chấp nhận thư.

Trong bản `.env.example` hiện tại, các biến SMTP còn trống nên email **chưa gửi được cho đến khi bạn cấu hình**. SMTP cũng được dùng để gửi mã quên mật khẩu 6 số; mã có hiệu lực 10 phút, tối đa 5 lần nhập. Tài khoản cần có email đã đăng ký (Admin khởi tạo từ `.env` có thể cập nhật email trong hồ sơ). Nếu sai App Password hoặc Gmail từ chối đăng nhập, xem lỗi `[alert]` trong terminal backend. Cấu hình SMTP không hợp lệ cũng có thể khiến Gmail từ chối gửi.

## API chính

- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/auth/refresh` (xoay vòng refresh token)
- `GET /api/auth/admin/users`, `POST /api/auth/admin/users`, `PATCH /api/auth/admin/users/:id`, `DELETE /api/auth/admin/users/:id` (Admin)
- `GET /api/health`, `GET /api/monitors`, `POST /api/monitors` (Admin)
- `PATCH /api/monitors/:id`, `DELETE /api/monitors/:id`
- `POST /api/monitors/:id/check`, `GET /api/monitors/:id/checks?range=7d`
- `POST /api/agents`, `GET /api/agents`, `GET /api/agents/:id/metrics?range=1d`, `DELETE /api/agents/:id` (Admin)
- `GET/POST /api/monitoring-targets`, `PATCH /api/monitoring-targets/:id` (Admin quản lý nhiều loại đối tượng)
- `GET/POST /api/analysis-servers`, `PATCH/DELETE /api/analysis-servers/:id`, `POST /api/analysis-servers/:id/credentials/rotate` (Admin)
- `POST /api/analysis-server/auth`, `POST /api/analysis-server/heartbeat`, `POST /api/analysis-server/ingest` (Analysis Server)
- `GET /api/log-analysis`, `/api/log-correlations`, `/api/log-anomalies`, `/api/root-causes`, `/api/dashboard/system-summary` (Admin); `GET /api/system-incidents` (Admin xem tất cả, User chỉ xem ERROR/CRITICAL của website được gán), `PATCH /api/system-incidents/:id` (Admin)
- `POST /api/agent/auth` (đổi Monitoring/Log Agent credential lấy access JWT)
- `GET /api/agent/targets`, `POST /api/agent/http-checks` (Monitoring Agent kiểm tra website nội bộ đã gán)
- `POST /api/monitoring/heartbeat`, `POST /api/logs/ingest` (JWT riêng theo loại Agent)
- `POST /api/agent/metrics` (tương thích; Monitoring Agent JWT)
- `GET /api/incidents?range=7d`, `GET /api/reports?range=7d&monitorId=...`

Ngoại trừ `GET /api/health` và các API đăng nhập/đăng ký/đặt lại mật khẩu, API dữ liệu yêu cầu phiên đăng nhập. API quản lý website và kiểm tra thủ công yêu cầu Admin; dữ liệu đọc của User được lọc ở backend theo website đã gán. `range` hỗ trợ `1d`, `7d`, `30d`. Đây là đồ án giám sát và cảnh báo; hệ thống không tự động sửa website được theo dõi.

Xem [README2.md](./README2.md) để biết cách cấp token và cài Monitoring Agent trên máy chủ website, bao gồm cách nối Traffic cho ứng dụng Express.

Hướng dẫn triển khai Agent trên Ubuntu VM 1 và giao thức tích hợp Analysis Server trên Ubuntu VM 2: [VM 1](./docs/ubuntu-vm1-agent.md), [VM 2](./docs/ubuntu-vm2-analysis-server.md). Mã nguồn Analysis Server của VM 2 không nằm trong repository này; tài liệu VM 2 mô tả contract backend, chưa xác nhận tích hợp thực tế trên VM.
