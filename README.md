# SEGOO

## Menjalankan
1. Buat proyek Supabase, lalu jalankan semua migrasi berurutan di `supabase/migrations/` pada proyek baru/kosong.
2. Salin `.env.example` ke `.env`, isi URL dan publishable/anon key.
3. `npm install`, lalu `npm run dev`. Jalankan tes logika dengan `npm test`; verifikasi build/PWA dengan `npm run build && npm run preview`.
4. Simpan `package-lock.json` agar versi dependensi dapat dipasang ulang dengan konsisten.

## Uji manual
- [ ] Daftar, konfirmasi email, masuk, keluar.
- [ ] Setelah sekali masuk, matikan internet, muat ulang: aplikasi tetap terbuka.
- [ ] Akun B tidak bisa membaca baris `profiles` milik akun A (uji lewat API, bukan SQL Editor).
- [ ] Jalankan migrasi `0002_sync_foundation.sql`; akun hanya dapat membaca rekam sinkronisasi miliknya.
- [ ] Uji dua perangkat mengubah revisi yang sama; perubahan kedua harus tampil sebagai konflik dan kedua versi tetap tersedia.
- [ ] Daily Schedule: buat/edit/hapus aktivitas offline, pindah tanggal, dan pastikan aktivitas belum selesai tetap pada tanggal asal.
- [ ] Buat task terpisah dengan subtask; selesaikan subtask dan pastikan task induk tetap belum selesai.
- [ ] Buat dua aktivitas bertabrakan; pastikan peringatan muncul dan tidak ada aktivitas lama yang berubah.
- [ ] Jalankan, tutup, lalu buka kembali timer; pilih lanjutkan atau akhiri/koreksi dan pastikan durasi aktual hanya ditambahkan sekali.
- [ ] Terima rekomendasi lalu ubah waktunya; abaikan rekomendasi lain dan pastikan tidak ada blok dipindah otomatis.
- [ ] Tampilan di lebar ponsel dan laptop.

## Catatan
- Kode lama ada di `legacy/`. Impor data `dpt_*` dikerjakan bersama Fase 4.
- Login pertama butuh internet. Sesi yang disimpan Supabase SDK menjadi satu-satunya sumber identitas akun; ID pengguna mandiri di `localStorage` tidak dipercaya.
- IndexedDB dipisah per UUID akun dan tetap tersimpan setelah keluar. Data IndexedDB tidak terenkripsi; keluar hanya menutup akses sesi, bukan menghapus data lokal.
- Sinkronisasi memakai revisi optimistis. Pengiriman memakai RPC atomik dan ID operasi idempoten. Konflik menyimpan versi lokal dan cloud; pengguna memilih versi. Memilih lokal mengirim revisi baru dengan basis revisi cloud yang terlihat.
- Penghapusan tersinkron sebagai tombstone agar perangkat lain tidak menghidupkan kembali rekam lama. Jangan hapus baris sync secara manual.
- Penyimpanan modul menggunakan API `saveLocalRecord` di `src/lib/sync.js`; modul harus memakai ID stabil dan payload JSON. Jangan menulis langsung ke tabel cloud.
- Daily Schedule memakai modul `schedule_task` dan `schedule_block` pada penyimpanan lokal generik. Relasi blok ke task memakai `taskId`; task dapat memiliki beberapa blok dan subtask tersimpan di payload task.
- Jadwal menyimpan tanggal lokal dan waktu rencana secara terpisah dari menit aktual. Timer aktif disimpan di IndexedDB akun pada perangkat ini; hasil Stop masuk antrean sinkronisasi melalui `saveLocalRecord`.
- Rekomendasi penjadwalan hanya menyusun slot kosong lokal. Pengguna tetap mengonfirmasi atau mengeditnya; konflik waktu ditampilkan dan tidak memindahkan blok yang sudah ada.
- Blok yang belum selesai tetap pada tanggal dan statusnya. Menandai subtask selesai tidak mengubah status task induk.
- Phase 3 memakai modul lokal tersinkron `finance_wallet`, `finance_category`, dan `finance_transaction`; saldo wallet dihitung dari saldo awal dan ledger, bukan disimpan sebagai angka terpisah.
- Saldo awal wallet bukan pemasukan. Transfer antar-wallet disimpan sebagai satu transaksi ledger dan tidak dihitung sebagai pemasukan/pengeluaran pada laporan.
- Nominal keuangan memakai Rupiah bulat. Perangkat memvalidasi saldo nonnegatif sebelum menyimpan transaksi. Jika transaksi sah dari beberapa perangkat offline bergabung dan membuat saldo negatif, semua record dipertahankan dan halaman P/P/Saving menampilkan rekonsiliasi; pengguna mengoreksi ledger secara eksplisit.
- Kategori bawaan virtual dan dapat dikustomisasi per akun. Kategori yang dipakai diarsipkan agar riwayat tetap terbaca; yang tidak dipakai dapat dihapus tersinkron.
- Phase 4 memakai record `saving_goal`; alokasi/penarikan memakai satu record `finance_transaction` yang sama-sama dibaca P/P dan Saving. Sisi wallet dan tujuan dihitung dari record itu, sehingga transfer internal bukan income/expense dan tidak dihitung dua kali.
- Saldo awal eksternal disimpan pada tujuan sebagai saldo awal, bukan income. Penambahan/penarikan eksternal setelahnya memakai ledger Saving. Tujuan dengan saldo atau riwayat hanya dapat diarsipkan; penghapusan dibatasi untuk tujuan kosong.
- Validasi saldo P/P dan Saving untuk penulisan lokal berjalan di dalam transaksi Dexie yang juga mengantrekan record sync. Gabungan transaksi offline lintas perangkat yang menghasilkan saldo negatif tetap dipertahankan dan ditampilkan untuk rekonsiliasi.
- Pengingat Saving hanya tampil di aplikasi berdasarkan jadwal sekali, mingguan, atau bulanan. Nominalnya saran; setiap alokasi tetap memerlukan tinjauan dan konfirmasi pengguna. Tidak ada notifikasi push.
- Ikon dipotong dari PNG lembar identitas; ganti dengan SVG asli bila tersedia.
