import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { PatientDiagnosisService } from './patientDiagnosis.service.js';
import { toDiagnosisResponse, toDiagnosisSummary } from './patientDiagnosis.dto.js';
import { UPLOAD_FIELD, type Actor, type Perspective } from './patientDiagnosis.types.js';
import type { IPatientDiagnosis } from './patientDiagnosis.model.js';
import {
  documentMetaSchema,
  documentParamSchema,
  labTestParamSchema,
  patientIdParamSchema,
  recordIdParamSchema,
  recordListSchema,
  type AdminCreateInput,
  type AdminUpdateInput,
  type DoctorCreateInput,
  type DoctorUpdateInput,
  type PatientCreateInput,
} from './patientDiagnosis.validation.js';

const service = new PatientDiagnosisService();

type Handler = (req: AuthRequest, res: Response, next: NextFunction) => Promise<void>;

function actorOf(req: AuthRequest): Actor {
  const role = req.user!.role;
  return { userId: req.user!.userId, isAdmin: role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN };
}

function uploadedFile(req: AuthRequest): Express.Multer.File {
  const files = Array.isArray(req.files) ? req.files : req.files?.[UPLOAD_FIELD];
  const file = Array.isArray(files) ? files[0] : undefined;
  if (!file) throw new AppError(`A file is required in the "${UPLOAD_FIELD}" field`, 400, ErrorCode.BAD_REQUEST);
  return file;
}

async function respond(req: AuthRequest, res: Response, status: number, record: IPatientDiagnosis, perspective: Perspective, message?: string) {
  res.status(status).json({
    success: true,
    ...(message ? { message } : {}),
    data: await toDiagnosisResponse(record, perspective, req.user!.userId),
  });
}

/** Resolves the record in the URL for this side, then runs the action. */
function onRecord(perspective: Perspective, action: (record: IPatientDiagnosis, req: AuthRequest, res: Response) => Promise<void>): Handler {
  return async (req, res, next) => {
    try {
      const record = await service.resolve(perspective, actorOf(req), recordIdParamSchema.parse(req.params).id);
      await action(record, req, res);
    } catch (error) { next(error); }
  };
}

export class PatientDiagnosisController {
  // ---- read ----------------------------------------------------------------------

  list(perspective: Perspective): Handler {
    return async (req, res, next) => {
      try {
        const query = recordListSchema.parse(req.query);
        if (perspective !== 'admin' && (query.patientId || query.includeDeleted || query.onlyDeleted)) {
          throw new AppError('patientId / includeDeleted / onlyDeleted are admin filters', 400, ErrorCode.VALIDATION_ERROR);
        }
        const patientId = perspective === 'doctor' ? patientIdParamSchema.parse(req.params).patientId : undefined;
        const { records, total } = await service.list(perspective, actorOf(req), query, patientId);
        res.status(200).json({
          success: true,
          data: records.map((r) => toDiagnosisSummary(r, perspective, req.user!.userId)),
          pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
        });
      } catch (error) { next(error); }
    };
  }

  history(perspective: Perspective): Handler {
    return async (req, res, next) => {
      try {
        const patientId = perspective === 'patient' ? undefined : patientIdParamSchema.parse(req.params).patientId;
        res.status(200).json({ success: true, data: await service.history(perspective, actorOf(req), patientId) });
      } catch (error) { next(error); }
    };
  }

  get(perspective: Perspective): Handler {
    return onRecord(perspective, async (record, req, res) => respond(req, res, 200, record, perspective));
  }

  // ---- create --------------------------------------------------------------------

  createByDoctor: Handler = async (req, res, next) => {
    try {
      await respond(req, res, 201, await service.createByDoctor(actorOf(req), req.body as DoctorCreateInput), 'doctor', 'Diagnosis recorded');
    } catch (error) { next(error); }
  };

  createByPatient: Handler = async (req, res, next) => {
    try {
      await respond(req, res, 201, await service.createByPatient(actorOf(req), req.body as PatientCreateInput), 'patient', 'Record added to your history');
    } catch (error) { next(error); }
  };

  createByAdmin: Handler = async (req, res, next) => {
    try {
      await respond(req, res, 201, await service.createByAdmin(actorOf(req), req.body as AdminCreateInput), 'admin', 'Record created');
    } catch (error) { next(error); }
  };

  // ---- update --------------------------------------------------------------------

  updateByDoctor = onRecord('doctor', async (record, req, res) => {
    await respond(req, res, 200, await service.updateByDoctor(record, actorOf(req), req.body as DoctorUpdateInput), 'doctor', 'Diagnosis updated');
  });

  updateByAdmin = onRecord('admin', async (record, req, res) => {
    await respond(req, res, 200, await service.updateByAdmin(record, actorOf(req), req.body as AdminUpdateInput), 'admin', 'Record updated');
  });

  // ---- delete --------------------------------------------------------------------

  deleteByPatient = onRecord('patient', async (record, req, res) => {
    await service.softDelete(record, actorOf(req), 'patient');
    res.status(200).json({ success: true, message: 'Record deleted', data: { id: String(record._id) } });
  });

  deleteByAdmin = onRecord('admin', async (record, req, res) => {
    await service.hardDelete(record, actorOf(req));
    res.status(200).json({ success: true, message: 'Record permanently deleted', data: { id: String(record._id) } });
  });

  restore = onRecord('admin', async (record, req, res) => {
    await respond(req, res, 200, await service.restore(record, actorOf(req)), 'admin', 'Record restored');
  });

  // ---- files ---------------------------------------------------------------------

  addDocument(perspective: Perspective): Handler {
    return onRecord(perspective, async (record, req, res) => {
      const meta = documentMetaSchema.parse(req.body ?? {});
      await respond(req, res, 200, await service.addDocument(record, perspective, actorOf(req), uploadedFile(req), meta), perspective, 'Document uploaded');
    });
  }

  removeDocument(perspective: Perspective): Handler {
    return onRecord(perspective, async (record, req, res) => {
      const { documentId } = documentParamSchema.parse(req.params);
      await respond(req, res, 200, await service.removeDocument(record, perspective, actorOf(req), documentId), perspective, 'Document removed');
    });
  }

  setLabReport(perspective: Perspective): Handler {
    return onRecord(perspective, async (record, req, res) => {
      const { itemId } = labTestParamSchema.parse(req.params);
      await respond(req, res, 200, await service.setLabReport(record, perspective, actorOf(req), itemId, uploadedFile(req)), perspective, 'Report uploaded');
    });
  }
}
