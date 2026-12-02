# Scalable file storage module — automatic SEO image optimization

## What changed

Image uploads are now processed automatically before S3 receives them:

- JPEG, PNG, GIF, AVIF, and WebP inputs are decoded with `sharp`.
- Images are auto-rotated from EXIF orientation.
- Images are resized to fit within 1920 × 1920 without enlargement.
- Images are converted to WebP at quality 82.
- Public optimized images receive long-lived immutable cache headers.
- Storage keys put the descriptive slug first:
  `black-running-shoes-a1b2c3d4e5f6.webp`.
- Width and height are stored in the returned `StoredAsset`.
- Documents and videos are unchanged.

The provider abstraction remains unchanged. Application code still calls
`uploadAsset(...)` and never imports AWS.

## Dependency

```bash
npm i sharp
```

Existing dependencies remain:

```bash
npm i @aws-sdk/client-s3 @aws-sdk/lib-storage @aws-sdk/s3-request-presigner multer mongoose
npm i -D @types/multer
```

## Basic image upload

No controller rewrite is required:

```ts
const image = await uploadAsset({
  file: req.file!,
  folder: `products/${productId}/images`,
  visibility: 'public',

  // Optional SEO phrase. Do not include a path.
  filename: 'black-running-shoes',
});
```

The uploaded object is WebP even when the client sends JPG or PNG.

Example stored result:

```ts
{
  provider: 's3',
  storageKey: 'products/123/images/black-running-shoes-a1b2c3d4e5f6.webp',
  originalName: 'black-running-shoes.webp',
  sourceOriginalName: 'IMG_9281.JPG',
  mimeType: 'image/webp',
  extension: 'webp',
  size: 154820,
  width: 1200,
  height: 800,
  visibility: 'public',
  uploadedAt: new Date(),
}
```

## Custom optimization

```ts
const image = await uploadAsset({
  file: req.file!,
  folder: 'blog/banners',
  filename: articleSlug,
  visibility: 'public',
  imageOptimization: {
    quality: 86,
    maxWidth: 1600,
    maxHeight: 1000,
    effort: 5,
  },
});
```

Allowed values:

- `quality`: 1–100
- `maxWidth`: 1–10,000
- `maxHeight`: 1–10,000
- `effort`: 0–6
- `animated`: preserve animated GIF/WebP input; defaults to `true`

## Disable conversion for one image

Use this only when original bytes or format must be preserved:

```ts
const original = await uploadAsset({
  file: req.file!,
  folder: 'original-images',
  imageOptimization: false,
});
```

## Other file types

PDFs, DOC/DOCX, text, and videos go through the same provider upload path
without resizing or format conversion:

```ts
const document = await uploadAsset({
  file: req.file!,
  folder: 'documents',
  visibility: 'private',
});
```

## Returning the image

```ts
const url = await getAssetUrl(image);

res.status(201).json({
  success: true,
  data: {
    image: {
      url,
      width: image.width,
      height: image.height,
      mimeType: image.mimeType,
      size: image.size,
    },
  },
});
```

Use `width` and `height` on the frontend:

```tsx
<img
  src={image.url}
  alt={product.imageAlt}
  width={image.width}
  height={image.height}
  loading="lazy"
  decoding="async"
/>
```

Alt text belongs to the product, article, or profile record because it describes
the image in that page context. Store it beside the asset reference:

```ts
image: {
  asset: storedAssetSchema,
  alt: { type: String, required: true, maxlength: 300 },
}
```

## Multiple uploads

Every image in `uploadAssets` is optimized. Non-images are unchanged.

```ts
const files = await uploadAssets({
  files: req.files as Express.Multer.File[],
  folder: `posts/${postId}/resources`,
  concurrency: 4,
});
```

## Existing design rules

1. MongoDB stores `provider + storageKey`, not only a URL.
2. Existing assets keep their provider when the default provider changes.
3. URLs are resolved at response time.
4. Private files use signed URLs.
5. Multi-upload retains bounded concurrency and rollback.
6. Provider migration preserves existing bytes and does not re-optimize images.
