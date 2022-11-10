import express, { Request, Response, Router } from "express";
import "reflect-metadata";
import dotenv from "dotenv";
import { Action, useExpressServer } from "routing-controllers";
import path from "path";
import bodyParser from "body-parser";
import cors from "cors";
import { NextFunction } from "connect";
import { VerifyJwtToken } from "./utils/jwtUtils";
import { findUserByEmail } from "./services/User";
import multer from "multer";
import { genUUID } from "./utils";
import fs from "fs";
import config from "./config";
import AWS from "aws-sdk"
import { IncomingForm } from "formidable"
import PersistentFile from "formidable/PersistentFile";

dotenv.config();

// const ALLOWED_UPLOAD_FOLDERS = ["resumes", "avatars"];

// const multerStorage = multer.diskStorage({
//   destination: (req, file, cb) => {
//     const folder = req.body.type || "resumes";
//     const path = __dirname + `/../uploads/${folder}`;
//     console.log("upload path: ", path);
//     fs.mkdirSync(path, { recursive: true });
//     cb(null, path);
//   },
//   filename: (req, file, cb) => {
//     console.log(file);
//     const fileName = genUUID() + path.extname(file.originalname);
//     cb(null, fileName);
//   },
// });
// const upload = multer({ storage: multerStorage });
let s3: any;
try {
  s3 = new AWS.S3({
  accessKeyId: process.env.S3_ACCESS_KEY,
  secretAccessKey: process.env.S3_SECRET_KEY,
  endpoint: process.env.S3_ENDPOINT,
  s3ForcePathStyle: true,
  signatureVersion: "v4",
})
} catch (error) {
  console.error(error)
}

const uploadToS3 = async(req: any, res: any) => {
  console.log("uploading to s3");
  if(!process.env.S3_BUCKET) {
    res.status(500).send("S3_BUCKET not set")
    return
  }

  const form = new IncomingForm() as any
  form.uploadDir = path.join(__dirname, "..", "uploads");
  form.keepExtensions = true
  form.parse(req, async (err: any, fields: any, files: any) => {
    const fileObject = await files.file

    const buffer = fs.readFileSync(fileObject.filepath)

    const uuid = genUUID()

    const params = {
      Key: uuid,
      ContentType: fileObject.type,
      Body: buffer,
      Bucket: process.env.S3_BUCKET,
    }

    let put = s3.upload(params)

    try {
      const response = await put.promise()
  
      res.status(200).send({
        file: response.Location,
        result: true,
      })
    } catch (e) {
      console.error("error", e);
      res.status(500).send({
        result: false,
        error: e
      })
    }
  });
}

const getActualRequestDurationInMs = (start: any) => {
  const NS_PER_SEC = 1e9;
  const NS_TO_MS = 1e6;
  const diff = process.hrtime(start);
  return (diff[0] * NS_PER_SEC + diff[1]) / NS_TO_MS;
};

const logger = (req: Request, res: Response, next: NextFunction) => {
  let current_datetime = new Date();
  let formatted_date =
    current_datetime.getFullYear() +
    "-" +
    (current_datetime.getMonth() + 1) +
    "-" +
    current_datetime.getDate() +
    " " +
    current_datetime.getHours() +
    ":" +
    current_datetime.getMinutes() +
    ":" +
    current_datetime.getSeconds();
  const method = req.method;
  const url = req.url;
  const status = -res.statusCode;
  const start = process.hrtime();
  const durationInMs = getActualRequestDurationInMs(start);
  const log = `[${formatted_date}] ${method}:${url} ${status} ${durationInMs.toLocaleString()} ms`;
  console.log(log);
  next();
};

const app = express();
const port = process.env.PORT || 3001;

app.use(bodyParser.json());
app.use(logger);
app.use(express.static("uploads"));
app.use(cors());

app.post("/api/upload", (req, res) => {
  console.log("uploading");
  return uploadToS3(req, res)
});

app.get("/health", (req, res) => {
  res.status(200).send("Ok");
});

useExpressServer(app, {
  controllers: [path.join(__dirname + "/controllers/*.ts")],
  authorizationChecker: async (action: Action) => {
    try {
      const token = action.request.headers.authorization.split(" ")[1];
      const data = VerifyJwtToken(token);
      if (data && data.email) {
        const user = await findUserByEmail(data.email);
        if (user) {
          action.request.user = user;
          return true;
        }
      }
      return false;
    } catch (error) {
      return false;
    }
  },
  currentUserChecker: (action: Action) => action.request.user,
});

app.listen(port, function () {
  console.log(`App is listening on port ${port} !`);
});

// Without the following method Express will not be able to serialize BigInts for responses
(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};