import express, { type Application, type Request, type Response } from 'express';
import cors, { type CorsOptions } from 'cors';
import cookieParser from 'cookie-parser';
import { globalErrorHandler } from './middlewares/errorMiddleware.js';
import authRoutes from './modules/auth/auth.route.js';
import userRoutes from './modules/user/user.route.js';
import managedFileRoutes from './modules/managed-file/managedFile.route.js';
import assetRoutes from './modules/asset/asset.routes.js';
import roleRoutes from './modules/access-control/role.route.js';
import securityRoutes from './modules/security/ipBlock.route.js';
import patientProfileRoutes from './modules/Patient/patient-profile/patientProfile.route.js';
import patientDiagnosisRoutes from './modules/Patient/patient-diagnosis/patientDiagnosis.route.js';
import doctorProfileRoutes from './modules/doctor/doctor-profile/doctorProfile.route.js';
import doctorReviewRoutes from './modules/doctor/doctor-review/doctorReview.route.js';
import organizationRoutes from './modules/doctor/doctor-organization/organization.route.js';
import doctorAvailabilityRoutes from './modules/doctor/doctor-availability/doctorAvailability.route.js';
import appointmentRoutes from './modules/doctor/appointment/appointment.route.js';
import membershipRoutes from './modules/doctor/doctor-organization/organizationMembership.route.js';
import doctorDirectoryRoutes from './modules/doctor/doctor-directory/doctorDirectory.route.js';
import { securityHeaders } from './middlewares/securityHeaders.middleware.js';
import { enforceIpBlock } from './middlewares/ipBlock.middleware.js';
import { globalApiLimiter } from './middlewares/rateLimiter.middleware.js';
import { crossSiteMutationGuard, requestShapeGuard } from './middlewares/requestProtection.middleware.js';

const app: Application = express();
app.disable('x-powered-by');
app.set('query parser', 'simple');

app.set('trust proxy', resolveTrustProxy(process.env.TRUST_PROXY));

/**
 * Proxies whose X-Forwarded-For header is believed (needed for per-client rate limits).
 * Production sits behind one load balancer; in development only a proxy on this machine
 * (e.g. the Next.js dev server) is trusted, so a client cannot fake its IP.
 */
function resolveTrustProxy(value?: string): boolean | number | string {
  const raw = value?.trim();
  if (!raw) return process.env.NODE_ENV === 'production' ? 1 : 'loopback';
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

/**
 * The deployed docduniya-frontend; always allowed. Add other sites through CORS_ORIGINS.
 * Vercel also gives the project, every branch and every deployment its own URL.
 */
const LIVE_FRONTEND_ORIGINS = [
  'https://docduniya-frontend.vercel.app',
  'https://docduniya-frontend-princehrajbhars-projects.vercel.app',
  'https://docduniya-frontend-*-princehrajbhars-projects.vercel.app',
];

const configuredOrigins = [
  ...LIVE_FRONTEND_ORIGINS,
  process.env.FRONTEND_URL,
  ...(process.env.CORS_ORIGINS?.split(',') ?? []),
  ...(process.env.NODE_ENV !== 'production'
    ? ['http://localhost:3000', 'http://127.0.0.1:3000']
    : []),
]
  .map((value) => value?.trim().replace(/\/$/, ''))
  .filter((value): value is string => Boolean(value));

const allowedOrigins = new Set(configuredOrigins.filter((value) => !value.includes('*')));
const allowedOriginPatterns = configuredOrigins
  .filter((value) => value.includes('*') && value !== '*')
  .map(originGlobToRegExp);

const corsOptions: CorsOptions = {
  credentials: true,
  origin(origin, callback) {
    // Server-to-server calls and same-origin rewrites may not include Origin.
    if (!origin || isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error('Origin is not allowed by CORS'));
  },
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
};


function isAllowedOrigin(origin: string): boolean {
  const normalized = origin.replace(/\/$/, '');
  return (
    allowedOrigins.has(normalized) ||
    allowedOriginPatterns.some((pattern) => pattern.test(normalized))
  );
}

function originGlobToRegExp(value: string): RegExp {
  const escaped = value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '[^/]+')}$`);
}

app.use(securityHeaders);
app.use(cors(corsOptions));
app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use('/api', crossSiteMutationGuard, requestShapeGuard);

app.get('/', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'success', message: 'Server is up' });
});

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'success',
    message: 'Server is healthy',
    timestamp: new Date().toISOString(),
  });
});

app.use('/api', globalApiLimiter, enforceIpBlock);

app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/files', managedFileRoutes);
app.use('/api/assets', assetRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/security', securityRoutes);
app.use('/api/patient/profile', patientProfileRoutes);
app.use('/api/patient/diagnosis', patientDiagnosisRoutes);
app.use('/api/doctor/profile', doctorProfileRoutes);
app.use('/api/doctor/reviews', doctorReviewRoutes);
app.use('/api/doctor/organizations', organizationRoutes);
app.use('/api/doctor/availability', doctorAvailabilityRoutes);
app.use('/api/doctor/appointments', appointmentRoutes);
app.use('/api/doctor/memberships', membershipRoutes);
app.use('/api/public/doctors', doctorDirectoryRoutes);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ success: false, status: 'fail', code: 'BAD_REQUEST', message: 'Route not found' });
});

app.use(globalErrorHandler);

export default app;
