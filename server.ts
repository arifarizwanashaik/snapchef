import express from 'express';
import type { Request, Response } from 'express';
import { Pool } from 'pg';
import cors from 'cors';
import dotenv from 'dotenv';
import { GoogleGenerativeAI } from '@google/generative-ai';
import multer from 'multer';
import path from 'path';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

// Limit upload to 5MB
const upload = multer({ 
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 } 
});

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
});

// ---------------------------------------------------------
// 🚀 GEMINI 2.5 FLASH SETUP
// ---------------------------------------------------------
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");
const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });

// ---------------------------------------------------------
// 🔄 RETRY LOGIC (Critical for Vision API)
// ---------------------------------------------------------
async function generateWithRetry(parts: any[], retries = 5, delay = 2000) {
    for (let i = 0; i < retries; i++) {
        try {
            const result = await model.generateContent(parts);
            return result;
        } catch (error: any) {
            console.log(`⚠️ Gemini 2.5 Vision busy. Retrying in ${delay/1000}s... (Attempt ${i + 1})`);
            await new Promise(res => setTimeout(res, delay));
            delay *= 1.5; // Exponential backoff
        }
    }
    throw new Error("Gemini 2.5 is overloaded. Please try again.");
}

const initDb = async () => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS recipes (
                id SERIAL PRIMARY KEY,
                title TEXT,
                ingredients TEXT,
                instructions TEXT,
                calories INTEGER,
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);
        console.log("✅ Database connected");
    } catch (err) {
        console.error("❌ DB Error:", err);
    }
};
initDb();

app.post('/api/snap', upload.single('image'), async (req: Request, res: Response): Promise<void> => {
    try {
        const file = req.file;
        if (!file) {
            res.status(400).json({ error: "No image uploaded" });
            return;
        }

        console.log("📸 Processing image with Gemini 2.5...");

        // A. Prepare Image
        const imagePart = {
            inlineData: {
                data: file.buffer.toString('base64'),
                mimeType: file.mimetype
            }
        };

        // B. Vision Prompt
        const prompt = `
            Look at this image of food ingredients.
            1. Identify the ingredients you see.
            2. Suggest ONE delicious recipe I can make with them.
            
            OUTPUT JSON ONLY:
            {
                "title": "Recipe Name",
                "detectedIngredients": ["Egg", "Flour"],
                "instructions": ["Step 1", "Step 2"],
                "calories": 350,
                "cookingTime": "15 mins"
            }
            Do not use markdown.
        `;

        // C. Call AI with Retry
        const result = await generateWithRetry([imagePart, { text: prompt }]);
        const responseText = result.response.text().trim();
        
        // D. Clean JSON
        const cleanJson = responseText.replace(/```json/g, '').replace(/```/g, '');
        const recipe = JSON.parse(cleanJson);

        // E. Save to DB
        const saved = await pool.query(
            "INSERT INTO recipes (title, ingredients, instructions, calories) VALUES ($1, $2, $3, $4) RETURNING id",
            [recipe.title, recipe.detectedIngredients.join(', '), recipe.instructions.join('\n'), recipe.calories]
        );

        res.json({ success: true, id: saved.rows[0].id, data: recipe });

    } catch (err: any) {
        console.error("Error:", err.message);
        res.status(500).json({ error: "Recipe generation failed. Try a clearer photo." });
    }
});

app.get('/', (req, res) => {
    res.sendFile(path.join(process.cwd(), 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`👨‍🍳 SnapChef AI Ready (Gemini 2.5 Flash)`);
});