import { isAvatarPhoto, type AvatarPhoto } from '../modules/watch_together/profile';

// 仅保留中心正方形，重新编码时不会带上 EXIF 和原图路径。
export async function thumbnail(file: File): Promise<AvatarPhoto> {
    if (!file.size || file.size > 8 * 1024 * 1024) throw new Error('请选择 8 MB 以内的图片');
    if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 图片');
    const bitmap = await createImageBitmap(file).catch(() => { throw new Error('图片无法读取，请换一张'); });
    try {
        const { width, height } = bitmap;
        if (width * height > 40_000_000) throw new Error('图片分辨率过大，请换一张');
        const side = Math.min(width, height);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 96;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法生成头像');
        ctx.fillStyle = '#343841';
        ctx.fillRect(0, 0, 96, 96);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, (width-side)/2, (height-side)/2, side, side, 0, 0, 96, 96);
        for (const quality of [0.86,0.72,0.55]) {
            const data = canvas.toDataURL('image/jpeg', quality);
            if (isAvatarPhoto(data)) return data;
        }
        throw new Error('缩略图生成失败');
    } finally { bitmap.close(); }
}
