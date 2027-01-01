import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import { User } from './user.model.js';
import { RefreshToken } from '../auth/refreshToken.model.js';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function listCustomers({ page = 1, limit = 20, q, isActive }) {
  const filter = { role: 'customer' };
  if (typeof isActive === 'boolean') {
    filter.isActive = isActive;
  }
  if (q) {
    const safe = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: safe }, { email: safe }, { phone: safe }];
  }

  const skip = (page - 1) * limit;
  const [customers, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    User.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: customers.map((c) => c.toSafeJSON()),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  };
}

export async function getCustomerById(id) {
  const customer = await User.findOne({ _id: id, role: 'customer' });
  if (!customer) {
    throw new AppError('NOT_FOUND', 'Customer not found', 404);
  }
  return customer.toSafeJSON();
}

export async function updateCustomerStatus(id, isActive) {
  const dbSession = await mongoose.startSession();
  let updatedCustomer = null;

  try {
    await dbSession.withTransaction(async () => {
      updatedCustomer = null;
      const customer = await User.findOneAndUpdate(
        { _id: id, role: 'customer' },
        { $set: { isActive } },
        { returnDocument: 'after', session: dbSession }
      );

      if (!customer) {
        throw new AppError('NOT_FOUND', 'Customer not found', 404);
      }

      if (!isActive) {
        await RefreshToken.updateMany(
          { userId: customer._id, revokedAt: null },
          { $set: { revokedAt: new Date() } },
          { session: dbSession }
        );
      }

      updatedCustomer = customer;
    });
  } finally {
    await dbSession.endSession();
  }

  return updatedCustomer.toSafeJSON();
}
