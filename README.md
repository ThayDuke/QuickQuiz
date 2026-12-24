# QuickQuiz (QQ) ⚡

> **Trích xuất từ hệ thống DEC** — Công cụ tạo bài trắc nghiệm độc lập chuẩn DEC từ dữ liệu thô (Word, Excel, Text, Ảnh) và tự động host trực tiếp trên Cloudflare.

---

## 🌟 Tính Năng Nổi Bật
- **Hỗ trợ đa định dạng đầu vào:**
  - 📝 Text thô & clipboard
  - 📄 File Microsoft Word (`.docx`) — bóc tách trực tiếp bằng Mammoth.js
  - 📊 File Microsoft Excel (`.xlsx`, `.xls`) — bóc tách bảng biểu bằng SheetJS
  - 🖼️ Hình ảnh đề thi (`.png`, `.jpg`) — bóc tách thông minh qua Gemini 2.0 Flash Vision
- **Bộ quét Rule-based thông minh:**
  - Nhận dạng tự động các mẫu câu hỏi tiếng Việt & tiếng Anh (`Câu 1`, `Question 1`, `A. B. C. D.`, `Đáp án: A`, `Giải thích: ...`).
  - Hỗ trợ nhập trực tiếp mảng JSON / JS items theo chuẩn DEC.
- **Cơ chế Fallback AI có kiểm soát:**
  - Khi dữ liệu không có cấu trúc trắc nghiệm rõ ràng, hệ thống hiển thị cảnh báo và xin phê duyệt sử dụng AI để tự động sinh 10 câu trắc nghiệm chuẩn sư phạm DEC.
- **Đóng gói chuẩn QQTemp.html:**
  - Sử dụng template độc lập của DEC, nhúng toàn bộ CSS, JS, font Be Vietnam Pro và icon FontAwesome inline.
- **Xuất bản tức thì:**
  - 📥 **Tải về máy:** File `.html` chạy offline 100% không cần mạng hay server.
  - ☁️ **Host trên Cloudflare:** Lưu vào Cloudflare KV và cấp ngay đường link trực tuyến (`/q/:id`) để học sinh làm bài ngay trên điện thoại/máy tính.

---

## 🚀 Hướng Dẫn Cài Đặt & Chạy Cục Bộ

### 1. Yêu Cầu
- Node.js (phiên bản 18 trở lên)
- Wrangler CLI (`npm i -g wrangler`)

### 2. Chạy Môi Trường Phát Triển
```bash
cd QuickQuiz
npm install
npm run dev
```
Trình duyệt sẽ mở tại: `http://localhost:8788`

---

## ☁️ Hướng Dẫn Triển Khai Lên Cloudflare Pages

### 1. Tạo KV Namespace
```bash
npx wrangler kv:namespace create QUIZ_KV
```
Sao chép `id` nhận được và dán vào file `wrangler.toml`.

### 2. Cấu Hình Biến Môi Trường (Secret)
Thêm biến `GEMINI_API_KEY` trên Cloudflare Pages Dashboard:
- Vào **Cloudflare Pages** -> Dự án `QuickQuiz` -> **Settings** -> **Environment variables**.
- Thêm biến `GEMINI_API_KEY` với giá trị là Google Gemini API Key từ [Google AI Studio](https://aistudio.google.com/).

### 3. Deploy
```bash
npm run deploy
```

---

## 📜 Bản Quyền
- Bản quyền thuộc về **DEC - Thầy Đức tiếng Anh** (0966939583).
