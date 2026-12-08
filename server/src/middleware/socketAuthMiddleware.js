import { verifyToken } from "@clerk/backend";

export function createSocketAuthMiddleware({
  tokenVerifier = verifyToken,
  secretKey = process.env.CLERK_SECRET_KEY,
} = {}) {
  return async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;

      if (!token) {
        return next(new Error("Unauthorized socket connection"));
      }

      const verifiedToken = await tokenVerifier(token, { secretKey });
      const userId = verifiedToken?.sub || verifiedToken?.data?.sub;

      if (!userId) {
        return next(new Error("Unauthorized socket connection"));
      }

      socket.data.userId = userId;
      return next();
    } catch {
      return next(new Error("Unauthorized socket connection"));
    }
  };
}
