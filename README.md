# KosFly — Belajar Kosakata dengan Cepat

KosFly adalah permainan mengetik terjemahan bahasa Indonesia dan bahasa Inggris dengan aliran kata bergaya Monkeytype. Pemain mengetik terjemahan kata yang tampil, lalu menekan Spasi untuk melanjutkan ke kata berikutnya.

Situs: https://kosfly.my.id/

## Fitur

### Cara berlatih

- **Dengan Terjemahan** — kata sumber dan terjemahannya tampil bergantian dalam aliran. Pemain mengetik menimpa keduanya.
- **Tanpa Terjemahan** — hanya kata sumber yang tampil. Pemain mengingat sendiri terjemahannya, dan petunjuk kecil muncul di atas kata saat mulai mengetik.
- **Dua arah bahasa** — Indonesia ke Inggris dan Inggris ke Indonesia.
- **Sinonim diterima** — jawaban alternatif yang sesuai tetap dianggap benar, termasuk sinonim bahasa Indonesia yang tercatat dalam KBBI.

### Sumber kata

- **Semua Bank** — kata diambil dari bank kosakata sesuai tingkat yang dipilih.
- **Belum Hafal** — hanya kata dalam Buku Koleksi yang belum ditandai hafal, dari semua tingkat.
- **Tiga tingkat kosakata** — Dasar, Menengah, dan Akademik.
- **Jumlah kata fleksibel** — pilihan cepat atau jumlah khusus dari 5 sampai 200 kata.

### Buku Koleksi

- Kata yang selesai dilatih tercatat otomatis ke dalam Buku Koleksi.
- Setiap kata dapat ditandai sudah hafal. Kata yang ditandai hafal tidak muncul lagi pada tes berikutnya.
- Pencarian kata dalam bahasa Indonesia dan bahasa Inggris.
- Penyaringan berdasarkan tingkat dan status hafal.
- Kata yang belum hafal ditampilkan lebih dahulu.
- Tombol **Latih Belum Hafal** untuk langsung berlatih dari kata yang belum ditandai hafal.
- Progres koleksi dan jumlah kata yang sudah hafal ditampilkan dalam panel.

### Main Bareng

- Adu kecepatan 1 lawan 1 melalui kode room atau tautan undangan.
- Host menentukan arah bahasa, tingkat, cara berlatih, dan durasi 30, 60, atau 90 detik.
- Kedua pemain menerima urutan kata yang sama dan mulai setelah hitung mundur.
- Bar progres kedua pemain tampil langsung selama lomba.
- Pemenang ditentukan dari jumlah huruf benar; akurasi menjadi penentu apabila skor seri.
- Hasil lomba menampilkan akurasi dan WPM, dengan pilihan tanding ulang.
- Koneksi memakai PeerJS/WebRTC antarpemain tanpa akun.

### Hasil tes

- Waktu pengerjaan.
- Kecepatan mengetik dalam kata per menit (WPM).
- Akurasi.
- Jumlah kata yang benar.
- Daftar kata yang perlu diulang.
- Tombol **Ulangi yang Salah** untuk mengulang hanya kata yang terlewat atau salah.

### Pengalaman mengetik

- Caret halus dengan spring redaman kritis yang menjaga kecepatan gerak saat target berubah.
- Huruf benar, salah, dan huruf ekstra dibedakan dengan warna.
- Kata yang salah diberi garis bawah.
- Tiga baris kata terlihat, dengan baris aktif tetap berada di area tengah.
- Tema gelap Slate Cobalt yang nyaman untuk sesi latihan panjang.
- Dukungan mode kurangi gerakan dari sistem operasi.

## Kontrol

- **Spasi** — lanjut ke kata berikutnya.
- **Tab** — ulangi tes.
- **Tab + Enter** — mulai tes dengan kata baru.
- **Backspace** — hapus huruf sebelumnya.

## Teknologi

KosFly dibuat dengan HTML, CSS, dan JavaScript vanilla tanpa proses build. Mode Main Bareng memakai PeerJS untuk koneksi WebRTC antarpemain. Bank kosakata tersimpan di `data/vocab.json` dan `data/vocab.js`.

Progres Buku Koleksi dan status hafal tersimpan secara lokal di peramban pengguna melalui `localStorage`, sehingga tidak memerlukan akun.

## Menjalankan secara lokal

Buka `index.html` langsung di peramban, atau jalankan server statis sederhana dari folder proyek:

```bash
python -m http.server 8000
```

Lalu buka http://localhost:8000/.
