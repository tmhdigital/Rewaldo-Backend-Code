import { Types } from "mongoose";
import { DigitalCard } from "../../customer/digitalCard/digitalCard.model";
import { User } from "../../user/user.model";
import { CUSTOMER_SEGMENT, USER_STATUS } from "../../../../enums/user";
import { MerchantCustomer } from "./merchantCustomer.model";

type Id = string | Types.ObjectId;

/** Active customers who have this merchant's card (a purchase is not needed). */
export const getMerchantCardHolderIds = async (
  merchantId: Id
): Promise<string[]> => {
  const userIds = await DigitalCard.distinct("userId", {
    merchantId: new Types.ObjectId(String(merchantId)),
  });
  if (!userIds.length) return [];

  const users = await User.find({
    _id: { $in: userIds },
    status: USER_STATUS.ACTIVE,
  })
    .select("_id")
    .lean();

  return users.map((u: any) => u._id.toString());
};

/**
 * Card holders who can add a promotion of this segment to their wallet.
 * Same rule as addPromotionToDigitalCard: the customer's segment with THIS
 * merchant, and "new_customer" when there is no segment row yet.
 */
export const getCardHolderIdsForSegment = async (
  merchantId: Id,
  segment: string
): Promise<string[]> => {
  const holders = await getMerchantCardHolderIds(merchantId);
  if (!holders.length || segment === CUSTOMER_SEGMENT.ALL_CUSTOMER) {
    return holders;
  }

  const rows = await MerchantCustomer.find({
    merchantId: new Types.ObjectId(String(merchantId)),
    customerId: { $in: holders },
  })
    .select("customerId segment")
    .lean();

  const segmentByUser = new Map<string, string>(
    rows.map((r: any) => [r.customerId.toString(), r.segment])
  );
  return holders.filter(
    (id) => (segmentByUser.get(id) ?? CUSTOMER_SEGMENT.NEW_CUSTOMER) === segment
  );
};
