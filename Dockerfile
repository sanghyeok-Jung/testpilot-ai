# Use node base slim image (lightweight)
FROM node:20-slim

# Create and define active app workspace
WORKDIR /app

# Copy dependency manifest declarations
COPY package*.json ./

# Install dependencies (only production deps, omit devDependencies for minimal image weight)
RUN npm ci --omit=dev

# Copy application source files
COPY . .

# Expose HTTP port 3000 (Express & WebSocket traffic)
EXPOSE 3000

# Start express node server
CMD ["node", "src/index.js"]
