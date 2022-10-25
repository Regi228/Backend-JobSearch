import {
  Body,
  Get,
  Post,
  Put,
  QueryParam,
  JsonController,
  Authorized,
  CurrentUser,
} from "routing-controllers";
import { saveCandidate, getSavedCandidates } from "../services/Candidate";
import { FilterBody } from "../types/Common";
import { User } from "../types/User";
import { COMPANY } from "../utils/constant";

import db from "../utils/db";

import { JobFilter, USER_FILTER } from "../utils/FieldMatch";
import { getSavedJobs, saveJob } from "../utils/MainCrud";
import { clearPassword } from "../utils/password";
import { COORDINATOR } from "../utils/constant";
import { sendEmail, sendJobsToCandidates } from "../services/EmailService";
import { getJobsList } from "../services/Job";
import { normalizeFilters } from "./JobController";
import { Dictionary } from "typed-two-way-map";
import e from "express";

@JsonController("/api/candidate")
export class CandidateController {
  @Authorized()
  @Get("/savedJobs")
  async savedJobs(@QueryParam("candidate") candidate: string) {
    return await getSavedJobs(candidate);
  }

  @Authorized()
  @Get("/search")
  async searchById(@QueryParam("id") id: string) {
    try {
      const user = await db.user.findFirst({
        where: {
          id,
        },
        include: {
          candidate: true,
        },
      });

      let candidate;
      if (user) {
        const {
          password,
          candidate: userCandidate,
          ...returnableUserData
        } = user;
        candidate = {
          ...(userCandidate || {}),
          ...returnableUserData,
        };
      } else {
        candidate = await db.candidate.findFirst({
          where: {
            id,
          },
        });
      }

      return {
        candidate: clearPassword(candidate),
        message: !candidate ? "No user with given ID" : undefined,
      };
    } catch (error) {
      return { message: error };
    }
  }

  @Authorized()
  @Post("/search")
  async searchByFilters(@Body() body: FilterBody) {
    try {
      const { page, count, filters, fields } = body;

      const skip = (count || 0) * ((page - 1) || 0)

      const where = normalizeFilters(filters);

      let candidatesPromise;
      if (fields) {
        const _fields: Dictionary<boolean> = {}
        _fields['email'] = true;
        fields.forEach((field: string) => {
          _fields[field] = true
        })
        candidatesPromise = db.candidate.findMany({
          where,
          skip: skip < 0 ? 0 : skip,
          take: count,
          select: {
            id: true,
            ..._fields
          },
          orderBy: {
            firstName: "asc",
          }
        });
      } else {
        candidatesPromise = db.candidate.findMany({
          take: count || 100,
          skip: skip < 0 ? 0 : skip,
          include: {
            category: true,
          },
          where,
          orderBy: {
            firstName: "asc",
          }
        });
      }

      const totalPromise = db.candidate.count({ where });

      const [candidates, total] = await Promise.all([candidatesPromise, totalPromise]);

      candidates.forEach((candidate) => clearPassword(candidate));

      const emails = candidates.map((candidate: any) => candidate.email);
      const users = await db.user.findMany({
        where: {
          email: {
            in: emails
          }
        }
      });
      const extendedCandidates = candidates.map((candidate: any) => {
        const user = users.find(user => user.email === candidate.email);
        if (user) {
          candidate.user = user;
          delete candidate.user.password;
        }
        return candidate;
      });

      return {
        candidates: extendedCandidates,
        total,
      };
    } catch (error) {
      console.log(error);
      return { message: error };
    }
  }

  @Authorized()
  @Put("/save")
  async save(
    @Body() body: { candidate: string; company: string },
    @CurrentUser() authUser: User
  ) {
    if (authUser.role === COMPANY) {
      return await saveCandidate(body.candidate, body.company || authUser.id!);
    } else {
      return {
        result: false,
        message: "You are not a company",
      };
    }
  }

  @Authorized()
  @Get("/saved")
  async savedCandidates(
    @CurrentUser() authUser: User,
    @QueryParam("candidate") candidate: string
  ) {
    return await getSavedCandidates(candidate || authUser.id!);
  }

  @Authorized()
  @Post("/sendJobs")
  async sendJobs(
    @CurrentUser() authUser: User,
    @Body() body: { jobIds: string[]; candidateIds: string[] }
  ): Promise<any> {
    if (authUser.role !== COORDINATOR) {
      return {
        result: false,
        error: "You should be a coordinator for sending jobs to candidates",
      };
    }
    try {
      const jobsPromise = getJobsList(body.jobIds);
      const candidatesPromise = db.candidate.findMany({
        where: {
          id: {
            in: body.candidateIds,
          },
        },
      });

      const [jobs, candidates] = await Promise.all([
        jobsPromise,
        candidatesPromise,
      ]);

      const candidatesWithEmail = candidates.filter(
        (candidate) => candidate.email
      );

      let result;
      let sentTo;
      if (process.env.SEND_EMAILS_TO_CANDIDATES === "true") {
        const candidateEmails = candidatesWithEmail.map((candidate) => candidate.email!);
        sentTo = candidateEmails;
        result = await sendJobsToCandidates(jobs, candidateEmails);
      } else {
        console.log("Sending emails to candidates is disabled");
        console.log({ candidatesWithEmail });
        if (!process.env.TEST_SEND_EMAILS_TO) {
          result = true
        } else {
          const testSendTo = process.env.TEST_SEND_EMAILS_TO.split(",")
          sentTo = testSendTo;
          result = await sendJobsToCandidates(jobs, testSendTo);
        }
      }

      const candidateJobInvites = []

      for (const candidate of candidatesWithEmail) {
        for (const jobId of body.jobIds) {
          candidateJobInvites.push({
            candidateId: candidate.id,
            jobId: jobId,
          })
        }
      }

      if (result && candidateJobInvites?.length) {
        await db.candidateJobInvites.createMany({
          data: candidateJobInvites
        })
      }

      return {
        result
      };
    } catch (error) {
      return {
        result: false,
        error: "Please check email, jobIds and candidateIds",
      };
    }
  }
}
