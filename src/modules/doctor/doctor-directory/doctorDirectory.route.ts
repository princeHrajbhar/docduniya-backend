import { Router } from 'express';
import { DoctorDirectoryController } from './doctorDirectory.controller.js';

/**
 * Public doctor directory: no sign-in, read-only.
 *  - lists only verified, active doctors who made their profile public
 *  - booking stays behind sign-in: free slots at GET /api/doctor/availability/doctors/:doctorId/slots,
 *    booking at POST /api/doctor/appointments
 */

const router = Router();
const controller = new DoctorDirectoryController();

router.get('/', controller.list.bind(controller));
router.get('/:doctorId', controller.get.bind(controller));

export default router;
