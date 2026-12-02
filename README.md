# health-backend

Express 5 + MongoDB + Amazon S3 API containing only the platform foundation:

| Module | Mount | Purpose |
| --- | --- | --- |
| `auth` | `/api/auth` | Register/OTP verify, login, Google sign-in, rotating cookie sessions, password reset, lockout |
| `user` | `/api/user` | Admin user CRUD, verification, sessions, unlock, XLSX export |
| `access-control` | `/api/roles` | Roles and permissions (required by auth) |
| `security` | `/api/security` | IP blocking |
| `asset` + `storage` | `/api/assets` | Media library on S3 |
| `file-manager` + `managed-file` | `/api/files` | Generic file storage service and managed-file CRUD |

## Local development

```bash
cp .env.example .env
npm install
npm run dev
```

Uploads go to Amazon S3, so set `AWS_REGION`, `AWS_BUCKET_NAME` and AWS credentials in `.env`.

## First administrator

```bash
npm run admin:create   # uses ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_ROLE from .env
```

## Production

```bash
npm install
npm run build
npm start
```
