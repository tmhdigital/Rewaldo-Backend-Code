import { Server } from "socket.io";

// The Socket.IO server is created in server.ts and stored on `global.io`.
// getIO() returns that same instance (it used to return a separate variable
// that was never set, so every emit through it was silently skipped).
export const getIO = (): Server | undefined => global.io as Server | undefined;
