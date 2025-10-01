import { WebSocket } from 'ws';

const clients = new Map(); // Map of clientId -> WebSocket connection
const subscriptions = new Map(); // Map of eventType -> Set of clientIds

export function setupWebSocket(wss) {
  wss.on('connection', (ws, req) => {
    const clientId = generateClientId();
    clients.set(clientId, ws);
    
    console.log(`WebSocket client connected: ${clientId}`);
    
    ws.on('message', (message) => {
      try {
        const data = JSON.parse(message);
        handleWebSocketMessage(clientId, data);
      } catch (error) {
        console.error('WebSocket message parse error:', error);
      }
    });
    
    ws.on('close', () => {
      console.log(`WebSocket client disconnected: ${clientId}`);
      clients.delete(clientId);
      
      // Remove from all subscriptions
      subscriptions.forEach((clientSet) => {
        clientSet.delete(clientId);
      });
    });
    
    ws.on('error', (error) => {
      console.error(`WebSocket error for client ${clientId}:`, error);
    });
    
    // Send welcome message
    ws.send(JSON.stringify({
      type: 'connected',
      clientId,
      timestamp: new Date().toISOString()
    }));
  });
}

function handleWebSocketMessage(clientId, data) {
  const { type, payload } = data;
  
  switch (type) {
    case 'subscribe':
      subscribe(clientId, payload.eventType, payload.resourceId);
      break;
      
    case 'unsubscribe':
      unsubscribe(clientId, payload.eventType, payload.resourceId);
      break;
      
    case 'ping':
      const ws = clients.get(clientId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'pong',
          timestamp: new Date().toISOString()
        }));
      }
      break;
      
    default:
      console.log(`Unknown WebSocket message type: ${type}`);
  }
}

function subscribe(clientId, eventType, resourceId = null) {
  const subscriptionKey = resourceId ? `${eventType}:${resourceId}` : eventType;
  
  if (!subscriptions.has(subscriptionKey)) {
    subscriptions.set(subscriptionKey, new Set());
  }
  
  subscriptions.get(subscriptionKey).add(clientId);
  
  console.log(`Client ${clientId} subscribed to ${subscriptionKey}`);
  
  // Send confirmation
  const ws = clients.get(clientId);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: 'subscribed',
      eventType,
      resourceId,
      timestamp: new Date().toISOString()
    }));
  }
}

function unsubscribe(clientId, eventType, resourceId = null) {
  const subscriptionKey = resourceId ? `${eventType}:${resourceId}` : eventType;
  
  if (subscriptions.has(subscriptionKey)) {
    subscriptions.get(subscriptionKey).delete(clientId);
    
    // Clean up empty subscriptions
    if (subscriptions.get(subscriptionKey).size === 0) {
      subscriptions.delete(subscriptionKey);
    }
  }
  
  console.log(`Client ${clientId} unsubscribed from ${subscriptionKey}`);
}

export function broadcastProgress(resourceId, progressData) {
  const subscriptionKey = `progress:${resourceId}`;
  
  if (subscriptions.has(subscriptionKey)) {
    const message = JSON.stringify({
      type: 'progress',
      resourceId,
      data: progressData,
      timestamp: new Date().toISOString()
    });
    
    subscriptions.get(subscriptionKey).forEach(clientId => {
      const ws = clients.get(clientId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(message);
      }
    });
  }
}

export function broadcastToAll(data) {
  const message = JSON.stringify({
    ...data,
    timestamp: new Date().toISOString()
  });
  
  clients.forEach((ws, clientId) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  });
}

export function broadcastToEvent(eventType, data) {
  if (subscriptions.has(eventType)) {
    const message = JSON.stringify({
      type: eventType,
      data,
      timestamp: new Date().toISOString()
    });
    
    subscriptions.get(eventType).forEach(clientId => {
      const ws = clients.get(clientId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(message);
      }
    });
  }
}

function generateClientId() {
  return 'client_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

// Cleanup function to remove dead connections
export function cleanupConnections() {
  clients.forEach((ws, clientId) => {
    if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      clients.delete(clientId);
      
      // Remove from subscriptions
      subscriptions.forEach((clientSet) => {
        clientSet.delete(clientId);
      });
    }
  });
}

// Run cleanup every 30 seconds
setInterval(cleanupConnections, 30000);