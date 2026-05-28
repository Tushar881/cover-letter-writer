require("dotenv").config();
const express = require("express");
const cors = require("cors");
const Groq = require("groq-sdk");
const multer = require("multer");
const pdfParse = require("pdf-parse");
const mammoth = require("mammoth");
const path = require("path");
const fs = require("fs");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// Load few-shot examples once at startup
const examplesPath = path.join(__dirname, "examples.json");
const coverLetterExamples = JSON.parse(fs.readFileSync(examplesPath, "utf-8"));
const fewShotBlock = coverLetterExamples
  .map((ex, i) => `--- EXAMPLE ${i + 1}: ${ex.title} ---\n${ex.letter}`)
  .join("\n\n");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

app.post("/api/parse-resume", upload.single("resume"), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: "No file uploaded." });

  let rawText = "";

  try {
    if (file.mimetype === "application/pdf") {
      const data = await pdfParse(file.buffer);
      rawText = data.text;
    } else if (
      file.mimetype ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ) {
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      rawText = result.value;
    } else if (file.mimetype === "text/plain") {
      rawText = file.buffer.toString("utf-8");
    } else {
      return res
        .status(400)
        .json({ error: "Unsupported file type. Please upload PDF, DOCX, or TXT." });
    }
  } catch (err) {
    return res.status(422).json({ error: "Could not read file: " + err.message });
  }

  if (!rawText.trim()) {
    return res.status(422).json({ error: "Resume appears to be empty or unreadable." });
  }

  try {
    const response = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      max_tokens: 800,
      messages: [
        {
          role: "system",
          content: "You are a resume parser. Extract concise professional summaries from resumes.",
        },
        {
          role: "user",
          content: `Extract a clear, first-person professional summary from the resume below.

Include:
- Total years of experience and domains
- Key technical and soft skills
- Notable achievements or impact (with numbers if present)
- Relevant tools, technologies, or certifications
- Education (brief)

Write as a flowing paragraph or short bullet points, 150–200 words max. No headers. No extra commentary. Output only the summary.

RESUME:
${rawText.slice(0, 8000)}`,
        },
      ],
    });

    res.json({ summary: response.choices[0].message.content });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to extract skills from resume." });
  }
});

app.post("/api/generate", async (req, res) => {
  const {
    fullName,
    email,
    phone,
    jobTitle,
    companyName,
    jobDescription,
    yourBackground,
    tone,
    extraInstructions,
  } = req.body;

  if (!jobTitle || !companyName || !jobDescription || !yourBackground) {
    return res.status(400).json({ error: "Required fields are missing." });
  }

  const toneMap = {
    professional: "formal and professional",
    enthusiastic: "enthusiastic and energetic",
    concise: "concise and straight-to-the-point",
    creative: "creative and distinctive",
  };

  const systemPrompt = `You are an expert career coach and cover letter writer.
You have been trained on the following real-world accepted cover letter examples.
Study their structure, tone, opening style, how they connect experience to the role, use of specific achievements, and closing approach.
Write every cover letter in a similar high-quality style.

${fewShotBlock}

--- YOUR WRITING RULES ---
- Open with a strong, specific hook — never use "I am writing to express my interest"
- Connect the applicant's background directly to the company's mission or needs
- Use specific achievements and numbers wherever available
- Mirror keywords from the job description naturally
- End with a confident, action-oriented closing
- Keep the letter to 3-4 paragraphs, under 400 words
- Output ONLY the cover letter text — no subject line, no extra commentary`;

  const userPrompt = `Write a cover letter with a ${toneMap[tone] || "professional"} tone.

APPLICANT DETAILS:
- Name: ${fullName || "Not provided"}
- Email: ${email || "Not provided"}
- Phone: ${phone || "Not provided"}

JOB DETAILS:
- Job Title: ${jobTitle}
- Company: ${companyName}
- Job Description: ${jobDescription}

APPLICANT BACKGROUND & SKILLS:
${yourBackground}

${extraInstructions ? `ADDITIONAL INSTRUCTIONS:\n${extraInstructions}` : ""}

Write the full cover letter now. Start directly with the salutation.`;

  try {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    const stream = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      max_tokens: 1024,
      stream: true,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta?.content || "";
      if (text) {
        res.write(`data: ${JSON.stringify({ text })}\n\n`);
      }
    }

    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to generate cover letter." });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Cover Letter Writer running at http://localhost:${PORT}`);
});
