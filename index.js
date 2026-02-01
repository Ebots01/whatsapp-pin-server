const express = require("express");
const bodyParser = require("body-parser");
const axios = require("axios");
const { put, list, del } = require("@vercel/blob");
const path = require("path");
require("dotenv").config();

const app = express();
app.use(bodyParser.json());

const PORT = process.env.PORT || 3000;

// ==========================================
// 1. HELPER FUNCTIONS
// ==========================================

function generatePin() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

// WhatsApp Message Sender
async function sendMessage(phoneId, to, textBody) {
  const senderId = phoneId || process.env.PHONE_NUMBER_ID; 
  try {
    await axios.post(
      `https://graph.facebook.com/v24.0/${senderId}/messages`, 
      {
        messaging_product: "whatsapp",
        to: to,
        type: "text",
        text: { body: textBody }
      },
      { 
        headers: { 
          Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
          "Content-Type": "application/json"
        } 
      }
    );
  } catch (err) {
    console.error("❌ Failed to send WhatsApp message");
  }
}

// Cleanup: Delete files older than 10 minutes
async function cleanupOldFiles() {
  try {
    const { blobs } = await list({ token: process.env.BLOB_READ_WRITE_TOKEN });
    const tenMinutesAgo = Date.now() - 10 * 60 * 1000; 

    const urlsToDelete = blobs
      .filter(blob => new Date(blob.uploadedAt).getTime() < tenMinutesAgo)
      .map(blob => blob.url);

    if (urlsToDelete.length > 0) {
      console.log(`🧹 Cleanup: Deleting ${urlsToDelete.length} files...`);
      await del(urlsToDelete, { token: process.env.BLOB_READ_WRITE_TOKEN });
    }
  } catch (error) {
    console.error("❌ Cleanup failed:", error.message);
  }
}

// ==========================================
// 2. WHATSAPP WEBHOOKS
// ==========================================

// Verification
app.get("/webhook", (req, res) => {
  if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === process.env.VERIFY_TOKEN) {
    res.status(200).send(req.query["hub.challenge"]);
  } else {
    res.sendStatus(403);
  }
});

// Message Handler
app.post("/webhook", async (req, res) => {
  const body = req.body;
  if (!body.object) return res.sendStatus(404);

  try {
    const message = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    const businessPhoneId = body.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id;

    if (message) {
      const { from, type: msgType } = message;

      if (msgType === "text") {
        await sendMessage(businessPhoneId, from, "👋 Send a Document or Photo to get a 4-digit PIN.");
      } 
      else if (msgType === "document" || msgType === "image") {
        console.log(`📂 Received ${msgType} from ${from}`);

        const mediaId = msgType === "document" ? message.document.id : message.image.id;
        const extension = msgType === "document" ? (path.extname(message.document.filename) || ".pdf") : ".jpg";
        const pin = generatePin();
        const fileName = `${pin}${extension}`;

        // 1. Get Facebook URL
        const urlRes = await axios.get(`https://graph.facebook.com/v24.0/${mediaId}`, {
            headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` }
        });

        // 2. Download File
        const fileRes = await axios.get(urlRes.data.url, {
            responseType: "arraybuffer",
            headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` }
        });

        // 3. Upload to Blob
        await put(fileName, fileRes.data, {
            access: 'public',
            token: process.env.BLOB_READ_WRITE_TOKEN,
            addRandomSuffix: false 
        });

        cleanupOldFiles();
        await sendMessage(businessPhoneId, from, `✅ *File Saved!*\n\nPIN: *${pin}*\nExpires in 10 mins.`);
      }
    }
    res.sendStatus(200);
  } catch (error) {
    console.error("❌ Error:", error.message);
    res.sendStatus(500);
  }
});

// ==========================================
// 3. FORCE DOWNLOAD ROUTE
// ==========================================
app.get("/download/:filename", async (req, res) => {
    try {
        const { filename } = req.params;
        // Find the file URL from Vercel Blob
        const { blobs } = await list({ token: process.env.BLOB_READ_WRITE_TOKEN });
        const blob = blobs.find(b => b.pathname === filename);

        if (!blob) return res.status(404).send("File not found or expired.");

        // Stream file to user as a download
        const response = await axios.get(blob.url, { responseType: 'stream' });
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        response.data.pipe(res);
    } catch (e) {
        res.status(500).send("Error downloading file.");
    }
});

// ==========================================
// 4. BROWSER UI (View & Download)
// ==========================================
app.get("/", async (req, res) => {
    try {
        await cleanupOldFiles();
        const { blobs } = await list({ token: process.env.BLOB_READ_WRITE_TOKEN });
        
        const fileRows = blobs.map(blob => `
            <tr>
                <td>
                    <div class="file-info">
                        <span class="pin-badge">${blob.pathname.split('.')[0]}</span>
                        <span class="file-name">${blob.pathname}</span>
                    </div>
                </td>
                <td>${new Date(blob.uploadedAt).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</td>
                <td><span class="status-tag">Active</span></td>
                <td>
                    <div class="action-buttons">
                        <a href="${blob.url}" target="_blank" class="btn btn-view" title="Open in new tab">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                            View
                        </a>
                        <a href="/download/${blob.pathname}" class="btn btn-download" title="Save to computer">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                            Download
                        </a>
                    </div>
                </td>
            </tr>
        `).join('');

        const html = `
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Media Gateway</title>
            <style>
                :root { --whatsapp-green: #25D366; --whatsapp-dark: #075E54; --bg: #f0f2f5; }
                body { font-family: 'Segoe UI', sans-serif; background: var(--bg); margin: 0; color: #333; }
                
                .header { background: var(--whatsapp-dark); color: white; padding: 1.5rem; text-align: center; }
                .container { max-width: 900px; margin: 2rem auto; padding: 0 1rem; }
                
                .stats-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1rem; margin-bottom: 2rem; }
                .stat-card { background: white; padding: 1.5rem; border-radius: 12px; box-shadow: 0 4px 12px rgba(0,0,0,0.08); text-align: center; border-bottom: 4px solid var(--whatsapp-green); }
                
                .table-container { background: white; border-radius: 12px; box-shadow: 0 4px 12px rgba(0,0,0,0.08); overflow: hidden; }
                .table-header { padding: 1.5rem; border-bottom: 1px solid #eee; }
                
                table { width: 100%; border-collapse: collapse; }
                th { background: #f8f9fa; padding: 1rem; text-align: left; color: #666; font-weight: 600; border-bottom: 1px solid #eee; }
                td { padding: 1rem; border-bottom: 1px solid #eee; vertical-align: middle; }
                
                .pin-badge { background: #e7fce3; color: #128C7E; padding: 6px 12px; border-radius: 6px; font-weight: bold; font-family: monospace; font-size: 1.2rem; margin-right: 10px; border: 1px solid #c8e6c9;}
                .status-tag { background: #fff3cd; color: #856404; padding: 4px 10px; border-radius: 20px; font-size: 0.75rem; font-weight: 700; text-transform: uppercase; }
                
                .action-buttons { display: flex; gap: 8px; }
                .btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 0.85rem; transition: 0.2s; border: 1px solid transparent; }
                
                /* View Button Styling */
                .btn-view { color: #075E54; background-color: #f0f2f5; border-color: #d1d7db; }
                .btn-view:hover { background-color: #e2e5e9; }
                
                /* Download Button Styling */
                .btn-download { color: white; background-color: var(--whatsapp-green); }
                .btn-download:hover { background-color: #20bd5a; transform: translateY(-1px); box-shadow: 0 2px 4px rgba(0,0,0,0.15); }

                .empty-state { padding: 4rem; text-align: center; color: #888; }
            </style>
        </head>
        <body>
            <div class="header"><h1>Media Gateway</h1></div>
            <div class="container">
                <div class="stats-bar">
                    <div class="stat-card"><h3>Active Files</h3><p>${blobs.length}</p></div>
                    <div class="stat-card"><h3>Expiry</h3><p>10 Mins</p></div>
                    <div class="stat-card"><h3>Status</h3><p style="color:#25D366">● Online</p></div>
                </div>

                <div class="table-container">
                    <div class="table-header"><h2>Received Documents</h2></div>
                    ${blobs.length > 0 ? `
                    <table>
                        <thead>
                            <tr>
                                <th>PIN / File</th>
                                <th>Time</th>
                                <th>Status</th>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>${fileRows}</tbody>
                    </table>
                    ` : `<div class="empty-state"><p>No active files.</p></div>`}
                </div>
            </div>
            <script>setTimeout(() => { location.reload(); }, 15000);</script>
        </body>
        </html>
        `;
        res.send(html);
    } catch (e) {
        console.error(e);
        res.status(500).send("Error loading dashboard.");
    }
});

app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));