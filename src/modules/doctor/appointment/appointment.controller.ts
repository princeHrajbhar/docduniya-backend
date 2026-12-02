import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { AppointmentService } from './appointment.service.js';
import { toAppointmentResponse, toAppointmentSummary, toDoctorSearchResult } from './appointment.dto.js';
import type { Actor, Perspective, TransitionName } from './appointment.types.js';
import {
  appointmentIdParamSchema,
  appointmentListSchema,
  doctorSearchSchema,
  type AdminBookingInput,
  type BookingInput,
  type CancelInput,
  type CompleteInput,
  type ConfirmInput,
  type NotesInput,
  type RescheduleInput,
} from './appointment.validation.js';
import type { IAppointment } from './appointment.model.js';

const service = new AppointmentService();

const idempotencyHeader = z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9._:-]+$/).optional();

function actorOf(req: AuthRequest): Actor {
  const role = req.user!.role;
  return { userId: req.user!.userId, isAdmin: role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN };
}

function respond(res: Response, status: number, appointment: IAppointment, perspective: Perspective, message?: string) {
  res.status(status).json({ success: true, ...(message ? { message } : {}), data: toAppointmentResponse(appointment, perspective) });
}

/** Body key wins; otherwise the standard `Idempotency-Key` header. */
function bookingInput(req: AuthRequest): BookingInput {
  const body = req.body as BookingInput;
  return { ...body, idempotencyKey: body.idempotencyKey ?? idempotencyHeader.parse(req.get('Idempotency-Key') ?? undefined) };
}

export class AppointmentController {
  // =========================================================================
  // Search & booking (patient)
  // =========================================================================

  async searchDoctors(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = doctorSearchSchema.parse(req.query);
      const result = await service.searchDoctors(query);
      res.status(200).json({
        success: true,
        data: await Promise.all(result.rows.map((row) => toDoctorSearchResult(row, result.organizations, query.mode))),
        range: { from: result.from, to: result.to },
        pagination: { page: query.page, limit: query.limit, total: result.total, totalPages: Math.ceil(result.total / query.limit) },
      });
    } catch (error) { next(error); }
  }

  async hold(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { appointment, replayed } = await service.hold(req.user!.userId, bookingInput(req));
      respond(res, replayed ? 200 : 201, appointment, 'patient', replayed ? 'Same request already processed' : 'Slot held. Confirm before it expires.');
    } catch (error) { next(error); }
  }

  async confirm(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const appointment = await service.resolve('patient', actorOf(req), appointmentIdParamSchema.parse(req.params).id);
      respond(res, 200, await service.confirm(appointment, req.body as ConfirmInput, actorOf(req)), 'patient', 'Appointment confirmed');
    } catch (error) { next(error); }
  }

  async book(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { appointment, replayed } = await service.book(req.user!.userId, bookingInput(req));
      respond(res, replayed ? 200 : 201, appointment, 'patient', replayed ? 'Same request already processed' : 'Appointment confirmed');
    } catch (error) { next(error); }
  }

  async bookForPatient(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as AdminBookingInput;
      const input = { ...body, idempotencyKey: body.idempotencyKey ?? idempotencyHeader.parse(req.get('Idempotency-Key') ?? undefined) };
      const { appointment, replayed } = await service.bookForPatient(input, actorOf(req));
      respond(res, replayed ? 200 : 201, appointment, 'admin', replayed ? 'Same request already processed' : 'Appointment booked for the patient');
    } catch (error) { next(error); }
  }

  async releaseHold(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const appointment = await service.resolve('patient', actorOf(req), appointmentIdParamSchema.parse(req.params).id);
      await service.releaseHold(appointment, actorOf(req));
      res.status(200).json({ success: true, message: 'Hold released', data: { id: String(appointment._id) } });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Shared by every side (the route decides the perspective)
  // =========================================================================

  list(perspective: Perspective) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const query = appointmentListSchema.parse(req.query);
        const { appointments, total } = await service.list(perspective, actorOf(req), query);
        res.status(200).json({
          success: true,
          data: appointments.map((a) => toAppointmentSummary(a, perspective)),
          pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
        });
      } catch (error) { next(error); }
    };
  }

  get(perspective: Perspective) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        respond(res, 200, await service.resolve(perspective, actorOf(req), appointmentIdParamSchema.parse(req.params).id), perspective);
      } catch (error) { next(error); }
    };
  }

  cancel(perspective: Perspective) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const appointment = await service.resolve(perspective, actorOf(req), appointmentIdParamSchema.parse(req.params).id);
        const updated = await service.cancel(appointment, perspective, actorOf(req), req.body as CancelInput);
        respond(res, 200, updated, perspective, updated.status === 'expired' ? 'Hold released' : 'Appointment cancelled');
      } catch (error) { next(error); }
    };
  }

  reschedule(perspective: Perspective) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const appointment = await service.resolve(perspective, actorOf(req), appointmentIdParamSchema.parse(req.params).id);
        respond(res, 200, await service.reschedule(appointment, perspective, actorOf(req), req.body as RescheduleInput), perspective, 'Appointment rescheduled');
      } catch (error) { next(error); }
    };
  }

  transition(perspective: Perspective, name: TransitionName) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const appointment = await service.resolve(perspective, actorOf(req), appointmentIdParamSchema.parse(req.params).id);
        const updated = await service.transition(appointment, name, perspective, actorOf(req), (req.body ?? {}) as CompleteInput);
        respond(res, 200, updated, perspective, `Appointment ${updated.status.replace('_', ' ')}`);
      } catch (error) { next(error); }
    };
  }

  notes(perspective: Perspective) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const appointment = await service.resolve(perspective, actorOf(req), appointmentIdParamSchema.parse(req.params).id);
        respond(res, 200, await service.updateNotes(appointment, perspective, actorOf(req), req.body as NotesInput), perspective, 'Notes saved');
      } catch (error) { next(error); }
    };
  }
}
