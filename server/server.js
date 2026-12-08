import "./src/config/env.js";
import app from "./src/app.js";
import connectDB from "./src/config/db.js";
import { createServer } from "http";
import { Server } from "socket.io";
import { buildAllowedOrigins, createOriginValidator } from "./src/config/origin.js";
import { createSocketAuthMiddleware } from "./src/middleware/socketAuthMiddleware.js";
import { registerUserSocket, setIO, unregisterSocket } from "./src/socketStore.js";

const PORT = process.env.PORT || 5000;
const allowedOrigins = buildAllowedOrigins();
const validateOrigin = createOriginValidator(allowedOrigins);

// create HTTP server
const server = createServer(app);

// create socket server
const io = new Server(server, {
  cors: {
    origin: validateOrigin,
    credentials: true,
  },
});

setIO(io);
io.use(createSocketAuthMiddleware());

// socket connection
io.on("connection", (socket) => {
  const userId = socket.data.userId;
  console.log("User connected:", userId, socket.id);
  registerUserSocket(userId, socket.id);
  console.log("Registered:", userId, socket.id);

  socket.on("disconnect", () => {
    console.log("User disconnected:", socket.id);
    unregisterSocket(socket.id);
  });
});

connectDB();

// start server
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
