FROM node:22-slim

WORKDIR /app

# Copy package files and install dependencies
COPY webcraft26/package*.json ./
RUN npm install

# Copy the rest of the webcraft26 source code
COPY webcraft26/ ./

# Build the production static bundle
RUN npm run build

# Install a lightweight static web server to serve the dist/ folder
RUN npm install -g serve

EXPOSE 8080
CMD ["serve", "-s", "dist", "-l", "8080"]
