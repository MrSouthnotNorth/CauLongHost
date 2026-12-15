# Nhóm Cầu Lông Chung — Web Thu Tiền & Chia Buổi VietQR

Ứng dụng web quản lý và thu tiền đánh cầu lông chung với 2 chế độ: **Người tự đăng kí** (mặc định) và **HOST**.

## Cách chạy

```bash
cd /Users/tt/.gemini/antigravity/scratch/badminton-fee-manager
npm start
```

Mở trình duyệt tại: `http://localhost:3000` (hoặc mở trên điện thoại cùng mạng Wi-Fi qua IP máy chủ, ví dụ `http://192.168.x.x:3000`).

> Ngoài ra, mở trực tiếp `public/index.html` cũng chạy được bằng `localStorage` trên trình duyệt, nhưng để nhiều người cùng đăng ký và thanh toán đồng bộ dữ liệu, hãy chạy `npm start`.

## Tài khoản HOST mặc định

- **Tên đăng nhập:** `NguyenThanhNam`
- **Mật khẩu:** `Tn20122007`

## Các tính năng chính

1. **Phân quyền ở góc trên bên phải:**
   - Mặc định mở trang ở chế độ **Người tự đăng kí** (chỉ thêm tên, tự đăng ký vào các mục của buổi đánh và thanh toán VietQR).
   - Bấm **🔐 HOST** ở góc trên phải để đăng nhập và mở quyền: `<+> Nhóm đánh`, điền/sửa tiền, thêm mục mới, xoá thành viên/buổi/giao dịch, cài đặt VietQR & ảnh QR.
   - Ở chế độ Người tự đăng kí, mọi nút xoá đều bị chặn với thông báo **"LIÊN HỆ RIÊNG NAM ĐỂ XOÁ"**.

2. **Thành viên đánh chung:**
   - Thêm tên một lần vào danh sách chung, sau đó ở từng buổi chỉ cần bấm chọn.

3. **Nhóm đánh & Chia nhiều mục riêng:**
   - Mỗi buổi có ngày đánh, số lượng người và nhiều khoản tự điền (`Tiền buổi đánh`, `Tiền nước`, `Tiền ăn sau buổi đánh`, hoặc thêm mục mới).
   - Mỗi khoản có số lượng người riêng và có thể tự add tên vào sau.

4. **Thanh toán & VietQR:**
   - Bấm **Thanh toán** để xem bảng chia đầu người.
   - Chọn **&lt;Thanh toán cho&gt;** một hoặc nhiều người cùng lúc, điền tên người nộp.
   - Hỗ trợ **VietQR tự động** (tự gắn số tiền & nội dung tên người nộp) và **Ảnh QR riêng của Host** (tải ảnh QR lên trong mục `⚙️ Cài đặt QR & HOST`).

5. **Tổng kết ở góc dưới:**
   - Luôn hiển thị tổng **Số buổi đã đánh** và **Tổng tiền đã chia** (kèm đã thu / còn thiếu và bảng công nợ từng thành viên).
