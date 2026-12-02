import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { DoctorAvailabilityService, type ManagedSchedule } from './doctorAvailability.service.js';
import { toScheduleResponse, toScheduleSummary, toSlotsResponse } from './doctorAvailability.dto.js';
import type { Actor } from './doctorAvailability.types.js';
import {
  scheduleIdParamSchema,
  scheduleListSchema,
  slotsParamSchema,
  slotsQuerySchema,
  timeOffParamSchema,
  type CreateScheduleInput,
  type TimeOffInput,
  type UpdateScheduleInput,
} from './doctorAvailability.validation.js';
import type { IDoctorAvailability } from './doctorAvailability.model.js';

const service = new DoctorAvailabilityService();

function actorOf(req: AuthRequest): Actor {
  const role = req.user!.role;
  return { userId: req.user!.userId, isAdmin: role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN };
}

/** The schedule named in the URL, if the caller may manage it. */
function targetOf(req: AuthRequest): Promise<ManagedSchedule> {
  const { id } = scheduleIdParamSchema.parse(req.params);
  return service.resolve(actorOf(req), id);
}

function respond(res: Response, status: number, schedule: IDoctorAvailability, message?: string) {
  res.status(status).json({ success: true, ...(message ? { message } : {}), data: toScheduleResponse(schedule) });
}

export class DoctorAvailabilityController {
  // =========================================================================
  // Schedules (organization creator: their organizations; admin: all)
  // =========================================================================

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      respond(res, 201, await service.create(req.body as CreateScheduleInput, actorOf(req)), 'Schedule created');
    } catch (error) { next(error); }
  }

  async list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = scheduleListSchema.parse(req.query);
      const { schedules, total } = await service.list(query, actorOf(req));
      res.status(200).json({
        success: true,
        data: schedules.map(toScheduleSummary),
        pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
      });
    } catch (error) { next(error); }
  }

  async get(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      respond(res, 200, (await targetOf(req)).schedule);
    } catch (error) { next(error); }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const schedule = await service.update(await targetOf(req), req.body as UpdateScheduleInput, actorOf(req));
      respond(res, 200, schedule, 'Schedule updated');
    } catch (error) { next(error); }
  }

  async remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const managed = await targetOf(req);
      await service.remove(managed, actorOf(req));
      res.status(200).json({ success: true, message: 'Schedule deleted', data: { id: String(managed.schedule._id) } });
    } catch (error) { next(error); }
  }

  async addTimeOff(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const schedule = await service.addTimeOff(await targetOf(req), req.body as TimeOffInput, actorOf(req));
      respond(res, 200, schedule, 'Time off added');
    } catch (error) { next(error); }
  }

  async removeTimeOff(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { itemId } = timeOffParamSchema.parse(req.params);
      const schedule = await service.removeTimeOff(await targetOf(req), itemId, actorOf(req));
      respond(res, 200, schedule, 'Time off removed');
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Doctor: own schedules (read-only)
  // =========================================================================

  async listMine(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const schedules = await service.listForDoctorUser(req.user!.userId);
      res.status(200).json({ success: true, data: schedules.map(toScheduleResponse) });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Bookable slots
  // =========================================================================

  async slots(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { doctorId } = slotsParamSchema.parse(req.params);
      const query = slotsQuerySchema.parse(req.query);
      res.status(200).json({ success: true, data: toSlotsResponse(await service.slots(doctorId, query)) });
    } catch (error) { next(error); }
  }
}
