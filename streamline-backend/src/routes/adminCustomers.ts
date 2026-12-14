import {centralAdminAccess} from "../lib/centralAdmin";
import {newNotices,checkNewNotice} from "../lib/adminNewNotices";
import { guestBookingPeriod } from "../lib/guestBookingPeriod";
import { sendCustomerPasswordInvite } from "../lib/customerPasswordInvite";
import { archiveAndDeleteCustomer } from "../lib/customerArchive";
import { Router } from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import {
  AccountStatus,
  AccountType,
  BillingFrequency,
  BillingInvoiceMode,
  BillingPaymentMode,
  Prisma,
} from "@prisma/client";
import { prisma } from "../lib/prisma";

const router = Router();

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

function getString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function getOptionalString(value: unknown) {
  const cleanValue = getString(value);
  return cleanValue || null;
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function requireAddressFields(
  addressLine1: string,
  townCity: string,
  postcode: string,
  country: string,
) {
  return Boolean(addressLine1 && townCity && postcode && country);
}

function getBoolean(value: unknown) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.toLowerCase() === "true";
  return false;
}

function getPositiveInteger(value: unknown, fallback: number) {
  const parsedValue = Number.parseInt(String(value ?? ""), 10);

  if (!Number.isFinite(parsedValue) || parsedValue < 1) {
    return fallback;
  }

  return parsedValue;
}

function isAccountType(value: string): value is AccountType {
  return Object.values(AccountType).includes(value as AccountType);
}

function isAccountStatus(value: string): value is AccountStatus {
  return Object.values(AccountStatus).includes(value as AccountStatus);
}

function requireAdmin(req: { headers: { [key: string]: unknown } }) { return centralAdminAccess(req); }

const commercialTariffAssignmentSelect = {
  tariffId: true,
  tariff: { select: { name: true } },
} satisfies Prisma.CommercialTariffAssignmentSelect;

function customerSelect() {
  return {
    id: true,
    accountNumber: true,
    commercialTariffAssignment: {
      select: commercialTariffAssignmentSelect,
    },
    accountType: true,
    accountStatus: true,
    companyName: true,
    name: true,
    email: true,
    username: true,
    phone: true,
    legalEntity: true,
    tradingName: true,
    companyRegistrationNumber: true,
    vatNumber: true,
    businessType: true,
    industry: true,
    companyWebsite: true,
    firstName: true,
    lastName: true,
    jobTitle: true,
    accountsEmail: true,
    alternativeContactNumber: true,
    mainContactName: true,
    registeredAddressLine1: true,
    registeredAddressLine2: true,
    registeredTownCity: true,
    registeredCounty: true,
    registeredPostcode: true,
    registeredCountry: true,
    tradingAddressDifferent: true,
    tradingAddressLine1: true,
    tradingAddressLine2: true,
    tradingTownCity: true,
    tradingCounty: true,
    tradingPostcode: true,
    tradingCountry: true,
    estimatedShipmentsPerMonth: true,
    typicalShipmentType: true,
    howDidYouHear: true,
    authorisedToCreateAccount: true,
    acceptedTerms: true,
    acceptedPrivacy: true,
    adminCreated: true,
    internalNote: true,
    createdAt: true,
    updatedAt: true,
    billingProfile: {
      select: {
        id: true,
        paymentMode: true,
        invoiceMode: true,
        billingFrequency: true,
        invoiceDayOfWeek: true,
        invoiceDayOfMonth: true,
        paymentTermsDays: true,
        accountsEmail: true,
        poRequired: true,
        creditLimit: true,
        creditFacilityOnHold: true,
        holdReason: true,
        reminderApproachingDue: true,
        reminderDueToday: true,
        reminderOverdue: true,
      },
    },
    tradeAccount: {
      select: {
        id: true,
        status: true,
        creditLimit: true,
        currentBalance: true,
        paymentTermsDays: true,
        approvedAt: true,
        rejectedAt: true,
        suspendedAt: true,
        reactivatedAt: true,
      },
    },
    _count: {
      select: {
        quotes: true,
        bookings: true,
        invoices: true,
        payments: true,
        savedRoutes: true,
        notes: true,
        documents: true,
      },
    },
  } satisfies Prisma.UserSelect;
}

async function generateAccountNumber() {
  const year = new Date().getFullYear();

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const sequence = crypto.randomInt(100000, 1000000);
    const accountNumber = `SL-CUS-${year}-${sequence}`;

    const existing = await prisma.user.findUnique({
      where: {
        accountNumber,
      },
      select: {
        id: true,
      },
    });

    if (!existing) {
      return accountNumber;
    }
  }

  throw new Error("Unable to generate a unique customer account number.");
}

router.get("/new-notices",async(req,res)=>{const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});try{res.setHeader("Cache-Control","no-store");res.json({notices:await newNotices("CUSTOMER")});}catch{res.status(500).json({error:"Unable to load new records."});}});
router.post("/new-notices/:id/check",async(req,res)=>{const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});try{await checkNewNotice("CUSTOMER",req.params.id);res.json({success:true});}catch{res.status(500).json({error:"Unable to mark record checked."});}});
router.get("/", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const page = getPositiveInteger(req.query.page, 1);
    const pageSize = Math.min(
      getPositiveInteger(req.query.pageSize, DEFAULT_PAGE_SIZE),
      MAX_PAGE_SIZE,
    );

    const search = getString(req.query.search);
    const accountType = getString(req.query.accountType).toUpperCase();
    const accountStatus = getString(req.query.accountStatus).toUpperCase();

    const where: Prisma.UserWhereInput = {};

    if (search) {
      where.OR = [
        {
          name: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          companyName: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          legalEntity: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          tradingName: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          email: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          accountsEmail: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          phone: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          alternativeContactNumber: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          accountNumber: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          vatNumber: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          companyRegistrationNumber: {
            contains: search,
            mode: "insensitive",
          },
        },
      ];
    }

    if (accountType && accountType !== "ALL") {
      if (!isAccountType(accountType)) {
        return res.status(400).json({
          error: "Invalid account type filter.",
        });
      }

      where.accountType = accountType;
    }

    if (accountStatus && accountStatus !== "ALL") {
      if (!isAccountStatus(accountStatus)) {
        return res.status(400).json({
          error: "Invalid account status filter.",
        });
      }

      where.accountStatus = accountStatus;
    }

    const [customers, total, typeTotals, statusTotals] = await Promise.all([
      prisma.user.findMany({
        where,
        select: customerSelect(),
        orderBy: [
          {
            createdAt: "desc",
          },
          {
            name: "asc",
          },
        ],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.user.count({
        where,
      }),
      prisma.user.groupBy({
        by: ["accountType"],
        _count: {
          _all: true,
        },
      }),
      prisma.user.groupBy({
        by: ["accountStatus"],
        _count: {
          _all: true,
        },
      }),
    ]);

    res.json({
      customers,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      summary: {
        byAccountType: Object.fromEntries(
          typeTotals.map((item) => [item.accountType, item._count._all]),
        ),
        byAccountStatus: Object.fromEntries(
          statusTotals.map((item) => [item.accountStatus, item._count._all]),
        ),
      },
    });
  } catch (error) {
    console.error("Admin customer list error:", error);

    res.status(500).json({
      error: "Unable to load customer accounts.",
    });
  }
});

router.post("/", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const commercialTariffId = getOptionalString(req.body.commercialTariffId);
    if (commercialTariffId) {
      const tariff = await prisma.commercialTariff.findUnique({
        where: { id: commercialTariffId },
        select: { id: true },
      });
      if (!tariff) return res.status(400).json({ error: "Select a valid commercial tariff." });
    }

    const accountTypeValue =
      getString(req.body.accountType).toUpperCase() || AccountType.BUSINESS;

    if (!isAccountType(accountTypeValue)) {
      return res.status(400).json({
        error: "Account type must be PRIVATE, BUSINESS or TRADE.",
      });
    }

    const firstName = getString(req.body.firstName);
    const lastName = getString(req.body.lastName);
    const suppliedName = getString(req.body.name);
    const companyName =
      getOptionalString(req.body.companyName) ||
      getOptionalString(req.body.legalEntity);
    const name =
      suppliedName ||
      `${firstName} ${lastName}`.trim() ||
      companyName ||
      "";

    const email = getString(req.body.email).toLowerCase();
    const accountsEmail =
      getString(req.body.accountsEmail).toLowerCase() || null;
    const phone =
      getOptionalString(req.body.phone) ||
      getOptionalString(req.body.contactNumber);
    const mainContactName =
      getOptionalString(req.body.mainContactName) || name;

    const registeredAddressLine1 = getString(
      req.body.registeredAddressLine1,
    );
    const registeredTownCity = getString(req.body.registeredTownCity);
    const registeredPostcode = getString(
      req.body.registeredPostcode,
    ).toUpperCase();
    const registeredCountry =
      getString(req.body.registeredCountry) || "United Kingdom";

    const tradingAddressDifferent =
      accountTypeValue !== AccountType.PRIVATE &&
      getBoolean(req.body.tradingAddressDifferent);
    const tradingAddressLine1 = getString(req.body.tradingAddressLine1);
    const tradingTownCity = getString(req.body.tradingTownCity);
    const tradingPostcode = getString(
      req.body.tradingPostcode,
    ).toUpperCase();
    const tradingCountry =
      getString(req.body.tradingCountry) || "United Kingdom";

    if (!name || !email || !phone) {
      return res.status(400).json({
        error: "Customer name, email address and contact number are required.",
      });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({
        error: "Enter a valid general email address.",
      });
    }

    if (accountTypeValue !== AccountType.PRIVATE && !companyName) {
      return res.status(400).json({
        error: "Business name is required for business and trade accounts.",
      });
    }

    if (accountTypeValue !== AccountType.PRIVATE && !mainContactName) {
      return res.status(400).json({
        error:
          "Main person to contact is required for business and trade accounts.",
      });
    }

    if (accountTypeValue !== AccountType.PRIVATE && !accountsEmail) {
      return res.status(400).json({
        error:
          "Accounts email address is required for business and trade accounts.",
      });
    }

    if (accountsEmail && !isValidEmail(accountsEmail)) {
      return res.status(400).json({
        error: "Enter a valid accounts email address.",
      });
    }

    if (
      !requireAddressFields(
        registeredAddressLine1,
        registeredTownCity,
        registeredPostcode,
        registeredCountry,
      )
    ) {
      return res.status(400).json({
        error:
          "Address line 1, town or city, postcode and country are required.",
      });
    }

    if (
      tradingAddressDifferent &&
      !requireAddressFields(
        tradingAddressLine1,
        tradingTownCity,
        tradingPostcode,
        tradingCountry,
      )
    ) {
      return res.status(400).json({
        error:
          "Complete the separate trading address before saving the account.",
      });
    }

    const existingUser = await prisma.user.findUnique({
      where: {
        email,
      },
      select: {
        id: true,
      },
    });

    if (existingUser) {
      return res.status(409).json({
        error: "A customer account already exists with this email address.",
      });
    }

    const username = getString(req.body.username).toLowerCase() || null;

    if (username) {
      const existingUsername = await prisma.user.findUnique({
        where: {
          username,
        },
        select: {
          id: true,
        },
      });

      if (existingUsername) {
        return res.status(409).json({
          error: "This username is already in use.",
        });
      }
    }

    const password = getString(req.body.password);

    if (password && password.length < 10) {
      return res.status(400).json({
        error: "Temporary password must contain at least 10 characters.",
      });
    }

    const passwordHash = password
      ? await bcrypt.hash(password, 12)
      : null;

    const accountNumber = await generateAccountNumber();

    const customer = await prisma.user.create({
      data: {
        accountNumber,
        accountType: accountTypeValue,
        accountStatus: AccountStatus.ACTIVE,
        companyName,
        name,
        email,
        username,
        phone,
        passwordHash,
        ...(commercialTariffId ? {
          commercialTariffAssignment: { create: { tariff: { connect: { id: commercialTariffId } } } },
        } : {}),

        legalEntity:
          getOptionalString(req.body.legalEntity) || companyName,
        tradingName: getOptionalString(req.body.tradingName),
        companyRegistrationNumber: getOptionalString(
          req.body.companyRegistrationNumber,
        ),
        vatNumber: getOptionalString(req.body.vatNumber),
        businessType: getOptionalString(req.body.businessType),
        industry: getOptionalString(req.body.industry),
        companyWebsite: getOptionalString(req.body.companyWebsite),

        firstName: firstName || null,
        lastName: lastName || null,
        jobTitle: getOptionalString(req.body.jobTitle),
        accountsEmail,
        alternativeContactNumber: getOptionalString(
          req.body.alternativeContactNumber,
        ),
        mainContactName,

        registeredAddressLine1,
        registeredAddressLine2: getOptionalString(
          req.body.registeredAddressLine2,
        ),
        registeredTownCity,
        registeredCounty: getOptionalString(req.body.registeredCounty),
        registeredPostcode,
        registeredCountry,

        tradingAddressDifferent,
        tradingAddressLine1:
          tradingAddressDifferent ? tradingAddressLine1 : null,
        tradingAddressLine2: getOptionalString(
          req.body.tradingAddressLine2,
        ),
        tradingTownCity:
          tradingAddressDifferent ? tradingTownCity : null,
        tradingCounty: getOptionalString(req.body.tradingCounty),
        tradingPostcode:
          tradingAddressDifferent ? tradingPostcode : null,
        tradingCountry:
          tradingAddressDifferent ? tradingCountry : null,

        estimatedShipmentsPerMonth: getOptionalString(
          req.body.estimatedShipmentsPerMonth,
        ),
        typicalShipmentType: getOptionalString(
          req.body.typicalShipmentType,
        ),
        howDidYouHear: getOptionalString(req.body.howDidYouHear),

        authorisedToCreateAccount: getBoolean(
          req.body.authorisedToCreateAccount,
        ),
        acceptedTerms: getBoolean(req.body.acceptedTerms),
        acceptedPrivacy: getBoolean(req.body.acceptedPrivacy),

        adminCreated: true,
        internalNote: getOptionalString(req.body.internalNote),

        billingProfile: {
          create: {
            paymentMode:
              accountTypeValue === AccountType.TRADE
                ? BillingPaymentMode.PAY_LATER
                : BillingPaymentMode.PAY_NOW,
            invoiceMode: BillingInvoiceMode.PER_BOOKING,
            billingFrequency: accountTypeValue === AccountType.TRADE ? BillingFrequency.MONTHLY : BillingFrequency.PER_BOOKING,
            paymentTermsDays: accountTypeValue === "TRADE" ? 14 : accountTypeValue === "BUSINESS" ? 0 : 30,
            accountsEmail,
            poRequired: false,
            creditLimit:
              accountTypeValue === AccountType.TRADE
                ? new Prisma.Decimal(2500)
                : null,
            creditFacilityOnHold: false,
          },
        },

        tradeAccount:
          accountTypeValue === AccountType.TRADE
            ? {
                create: {
                  companyName: companyName || name,
                  tradingName: getOptionalString(req.body.tradingName),
                  companyRegistrationNumber: getOptionalString(
                    req.body.companyRegistrationNumber,
                  ),
                  vatNumber: getOptionalString(req.body.vatNumber),
                  registeredAddressLine1,
                  registeredAddressLine2: getOptionalString(
                    req.body.registeredAddressLine2,
                  ),
                  registeredTownCity,
                  registeredCounty: getOptionalString(
                    req.body.registeredCounty,
                  ),
                  registeredPostcode,
                  registeredCountry,
                  tradingAddressDifferent,
                  tradingAddressLine1:
                    tradingAddressDifferent ? tradingAddressLine1 : null,
                  tradingAddressLine2: getOptionalString(
                    req.body.tradingAddressLine2,
                  ),
                  tradingTownCity:
                    tradingAddressDifferent ? tradingTownCity : null,
                  tradingCounty: getOptionalString(
                    req.body.tradingCounty,
                  ),
                  tradingPostcode:
                    tradingAddressDifferent ? tradingPostcode : null,
                  tradingCountry:
                    tradingAddressDifferent ? tradingCountry : null,
                  accountsContactName: mainContactName,
                  accountsEmail,
                  accountsPhone: phone,
                  primaryFirstName: firstName || null,
                  primaryLastName: lastName || null,
                  primaryEmail: email,
                  primaryMobile: phone,
                },
              }
            : undefined,
      },
      select: customerSelect(),
    });

    const passwordInvitation = await sendCustomerPasswordInvite(customer.id);
    res.status(201).json({
      success: true,
      customer,
      passwordInvitation,
    });
  } catch (error) {
    console.error("Admin customer creation error:", error);

    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        error: "A customer record already uses one of these unique values.",
      });
    }

    res.status(500).json({
      error: "Unable to create customer account.",
    });
  }
});


/* ---------------------------------
   Guest Bookings
---------------------------------- */

router.get("/guests", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const page = getPositiveInteger(req.query.page, 1);
    const pageSize = Math.min(
      getPositiveInteger(req.query.pageSize, DEFAULT_PAGE_SIZE),
      MAX_PAGE_SIZE,
    );
    const search = getString(req.query.search);

    const period = getString(req.query.period);
    if (period && !["CURRENT", "PREVIOUS"].includes(period)) return res.status(400).json({ error: "Choose current or previous guest bookings." });
    const where: Prisma.BookingWhereInput = {
      userId: null,
      ...(period ? { AND: [guestBookingPeriod(period)] } : {}),
    };

    if (search) {
      where.OR = [
        {
          reference: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          collectionAddress: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          deliveryAddress: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          customerReference: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          purchaseOrderNumber: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          quote: {
            is: {
              customerName: {
                contains: search,
                mode: "insensitive",
              },
            },
          },
        },
        {
          quote: {
            is: {
              customerEmail: {
                contains: search,
                mode: "insensitive",
              },
            },
          },
        },
        {
          quote: {
            is: {
              customerPhone: {
                contains: search,
                mode: "insensitive",
              },
            },
          },
        },
        {
          quote: {
            is: {
              companyName: {
                contains: search,
                mode: "insensitive",
              },
            },
          },
        },
      ];
    }

    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        orderBy: {
          createdAt: "desc",
        },
        include: {
          quote: true,
          vehicle: true,
          driver: true,
          payments: true,
          invoices: true,
          pod: true,
        },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.booking.count({
        where,
      }),
    ]);

    res.json({
      success: true,
      bookings,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    });
  } catch (error) {
    console.error("Admin guest booking list error:", error);

    res.status(500).json({
      error: "Unable to load guest bookings.",
    });
  }
});

router.get("/archives/:id", async (req, res) => {
  const admin = requireAdmin(req); if (!admin.authorised) return res.status(admin.status).json({ error: admin.error });
  const archive = await prisma.customerArchive.findUnique({ where: { id: req.params.id } });
  if (!archive) return res.status(404).json({ error: "Archive not found." });
  const scope = { archivedCustomerId: archive.id };
  const [quotes, bookings, invoices, payments] = await Promise.all([prisma.quote.findMany({ where: scope }), prisma.booking.findMany({ where: scope }), prisma.invoice.findMany({ where: scope }), prisma.payment.findMany({ where: scope })]);
  res.setHeader("Cache-Control", "no-store"); res.json({ archive, quotes, bookings, invoices, payments });
});

router.get("/:id", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const customer = await prisma.user.findUnique({
      where: {
        id: req.params.id,
      },
      select: {
        ...customerSelect(),
        notes: {
          orderBy: {
            createdAt: "desc",
          },
        },
        documents: {
          orderBy: {
            createdAt: "desc",
          },
        },
        quotes: {
          orderBy: {
            createdAt: "desc",
          },
          take: 20,
        },
        bookings: {
          orderBy: {
            createdAt: "desc",
          },
          take: 20,
          include: {
            vehicle: true,
            driver: true,
          },
        },
        invoices: {
          orderBy: {
            createdAt: "desc",
          },
          take: 20,
        },
        payments: {
          orderBy: {
            createdAt: "desc",
          },
          take: 20,
        },
        savedRoutes: {
          orderBy: {
            createdAt: "desc",
          },
          take: 20,
        },
      },
    });

    if (!customer) {
      return res.status(404).json({
        error: "Customer account not found.",
      });
    }

    res.json({
      success: true,
      customer,
    });
  } catch (error) {
    console.error("Admin customer detail error:", error);

    res.status(500).json({
      error: "Unable to load customer account.",
    });
  }
});

router.post("/:id/password-invitation", async(req,res)=>{
  const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});
  try {
    const result=await sendCustomerPasswordInvite(getString(req.params.id), true);
    res.status(result.sent?200:503).json({passwordInvitation:result,...(!result.sent?{error:result.error}:{})});
  }catch{res.status(500).json({error:"Unable to send the password setup link."});}
});

router.post("/:id/status", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const statusValue = getString(req.body.status).toUpperCase();
    const reason = getString(req.body.reason);

    if (!isAccountStatus(statusValue)) {
      return res.status(400).json({
        error: "Invalid account status.",
      });
    }

    if (statusValue !== AccountStatus.ACTIVE && reason.length < 5) {
      return res.status(400).json({
        error:
          "A reason of at least five characters is required when restricting an account.",
      });
    }

    const existingCustomer = await prisma.user.findUnique({
      where: {
        id: req.params.id,
      },
      include: {
        tradeAccount: true,
        billingProfile: true,
      },
    });

    if (!existingCustomer) {
      return res.status(404).json({
        error: "Customer account not found.",
      });
    }

    const customer = await prisma.$transaction(async (transaction) => {
      await transaction.user.update({
        where: {
          id: existingCustomer.id,
        },
        data: {
          accountStatus: statusValue as AccountStatus,
        },
      });

      if (existingCustomer.tradeAccount) {
        if (statusValue === AccountStatus.SUSPENDED) {
          await transaction.tradeAccount.update({
            where: {
              id: existingCustomer.tradeAccount.id,
            },
            data: {
              status: "SUSPENDED",
              suspendedAt: new Date(),
            },
          });
        } else if (
          statusValue === AccountStatus.ACTIVE &&
          existingCustomer.tradeAccount.status === "SUSPENDED"
        ) {
          await transaction.tradeAccount.update({
            where: {
              id: existingCustomer.tradeAccount.id,
            },
            data: {
              status: "APPROVED",
              reactivatedAt: new Date(),
            },
          });
        }
      }

      await transaction.customerNote.create({
        data: {
          userId: existingCustomer.id,
          body:
            statusValue === AccountStatus.ACTIVE
              ? `Account reactivated.${reason ? ` Reason: ${reason}` : ""}`
              : `Account changed to ${statusValue}. Reason: ${reason}`,
        },
      });

      return transaction.user.findUnique({
        where: {
          id: existingCustomer.id,
        },
        select: {
          ...customerSelect(),
          notes: {
            orderBy: {
              createdAt: "desc",
            },
          },
          documents: {
            orderBy: {
              createdAt: "desc",
            },
          },
          quotes: {
            orderBy: {
              createdAt: "desc",
            },
            take: 20,
          },
          bookings: {
            orderBy: {
              createdAt: "desc",
            },
            take: 20,
            include: {
              vehicle: true,
              driver: true,
            },
          },
          invoices: {
            orderBy: {
              createdAt: "desc",
            },
            take: 20,
          },
          payments: {
            orderBy: {
              createdAt: "desc",
            },
            take: 20,
          },
          savedRoutes: {
            orderBy: {
              createdAt: "desc",
            },
            take: 20,
          },
        },
      });
    });

    res.json({
      success: true,
      customer,
    });
  } catch (error) {
    console.error("Admin customer status update error:", error);

    res.status(500).json({
      error: "Unable to update customer account status.",
    });
  }
});

router.patch("/:id", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const existingCustomer = await prisma.user.findUnique({
      where: {
        id: req.params.id,
      },
      include: {
        tradeAccount: true,
      },
    });

    if (!existingCustomer) {
      return res.status(404).json({
        error: "Customer account not found.",
      });
    }

    const requestedTariff: unknown = req.body.commercialTariffId;
    if (requestedTariff !== undefined && requestedTariff !== null &&
        (typeof requestedTariff !== "string" || !requestedTariff.trim())) {
      return res.status(400).json({ error: "Select a valid commercial tariff or standard pricing." });
    }
    const commercialTariffId = typeof requestedTariff === "string" ? requestedTariff.trim() : requestedTariff === null ? null : undefined;
    if (commercialTariffId && !await prisma.commercialTariff.findUnique({
      where: { id: commercialTariffId },
      select: { id: true },
    })) {
      return res.status(400).json({ error: "Select a valid commercial tariff." });
    }

    const accountTypeValue = getString(req.body.accountType).toUpperCase();
    const accountStatusValue = getString(req.body.accountStatus).toUpperCase();

    if (accountTypeValue && !isAccountType(accountTypeValue)) {
      return res.status(400).json({
        error: "Invalid account type.",
      });
    }

    if (accountStatusValue && !isAccountStatus(accountStatusValue)) {
      return res.status(400).json({
        error: "Invalid account status.",
      });
    }

    const nextAccountType = accountTypeValue
      ? (accountTypeValue as AccountType)
      : existingCustomer.accountType;

    if(existingCustomer.accountType === "TRADE" && nextAccountType === "BUSINESS")return res.status(409).json({error:"Use Downgrade to Business in Trade Accounts so existing bookings and invoices retain their original Trade terms."});

    const nextCompanyName =
      req.body.companyName !== undefined
        ? getOptionalString(req.body.companyName)
        : existingCustomer.companyName;

    const nextName =
      req.body.name !== undefined
        ? getString(req.body.name)
        : existingCustomer.name;

    const nextAccountsEmail =
      req.body.accountsEmail !== undefined
        ? getOptionalString(req.body.accountsEmail)?.toLowerCase() || null
        : existingCustomer.accountsEmail;

    const nextPhone =
      req.body.phone !== undefined
        ? getOptionalString(req.body.phone)
        : existingCustomer.phone;

    const nextMainContactName =
      req.body.mainContactName !== undefined
        ? getOptionalString(req.body.mainContactName)
        : existingCustomer.mainContactName;

    if (nextAccountType !== AccountType.PRIVATE && !nextCompanyName) {
      return res.status(400).json({
        error: "Business name is required for business and trade accounts.",
      });
    }

    if (nextAccountType !== AccountType.PRIVATE && !nextAccountsEmail) {
      return res.status(400).json({
        error:
          "Accounts email address is required for business and trade accounts.",
      });
    }

    if (nextAccountsEmail && !isValidEmail(nextAccountsEmail)) {
      return res.status(400).json({
        error: "Enter a valid accounts email address.",
      });
    }

    const billingPaymentModeValue = getString(
      req.body.billingPaymentMode,
    ).toUpperCase();

    const billingInvoiceModeValue = getString(
      req.body.billingInvoiceMode,
    ).toUpperCase();

    const billingFrequencyValue = getString(
      req.body.billingFrequency,
    ).toUpperCase();

    const billingPaymentMode =
      billingPaymentModeValue &&
      Object.values(BillingPaymentMode).includes(
        billingPaymentModeValue as BillingPaymentMode,
      )
        ? (billingPaymentModeValue as BillingPaymentMode)
        : undefined;

    const billingInvoiceMode =
      billingInvoiceModeValue &&
      Object.values(BillingInvoiceMode).includes(
        billingInvoiceModeValue as BillingInvoiceMode,
      )
        ? (billingInvoiceModeValue as BillingInvoiceMode)
        : undefined;

    const billingFrequency =
      billingFrequencyValue &&
      Object.values(BillingFrequency).includes(
        billingFrequencyValue as BillingFrequency,
      )
        ? (billingFrequencyValue as BillingFrequency)
        : undefined;

    const billingAccountsEmail =
      req.body.billingAccountsEmail !== undefined
        ? getOptionalString(req.body.billingAccountsEmail)?.toLowerCase() ||
          null
        : undefined;

    const paymentTermsDays = nextAccountType === AccountType.TRADE ? 14 : nextAccountType === AccountType.BUSINESS ? 0 : (req.body.paymentTermsDays !== undefined ? Number(req.body.paymentTermsDays) : 30);

    const invoiceDayOfWeek =
      req.body.invoiceDayOfWeek !== undefined &&
      req.body.invoiceDayOfWeek !== null
        ? Number.parseInt(String(req.body.invoiceDayOfWeek), 10)
        : undefined;

    const invoiceDayOfMonth =
      req.body.invoiceDayOfMonth !== undefined &&
      req.body.invoiceDayOfMonth !== null
        ? Number.parseInt(String(req.body.invoiceDayOfMonth), 10)
        : undefined;

    const creditLimit =
      req.body.creditLimit !== undefined &&
      req.body.creditLimit !== null &&
      req.body.creditLimit !== ""
        ? new Prisma.Decimal(req.body.creditLimit)
        : req.body.creditLimit !== undefined
          ? null
          : undefined;

    if (billingPaymentModeValue && !billingPaymentMode) {
      return res.status(400).json({
        error: "Invalid billing payment mode.",
      });
    }

    if (billingInvoiceModeValue && !billingInvoiceMode) {
      return res.status(400).json({
        error: "Invalid invoice mode.",
      });
    }

    if (billingFrequencyValue && !billingFrequency) {
      return res.status(400).json({
        error: "Invalid billing frequency.",
      });
    }

    if (billingAccountsEmail && !isValidEmail(billingAccountsEmail)) {
      return res.status(400).json({
        error: "Enter a valid billing accounts email address.",
      });
    }

    if (
      paymentTermsDays !== undefined &&
      ![0, 7, 14, 30].includes(paymentTermsDays)
    ) {
      return res.status(400).json({
        error: "Payment terms must be 7, 14 or 30 days.",
      });
    }

    if (
      invoiceDayOfWeek !== undefined &&
      (!Number.isInteger(invoiceDayOfWeek) ||
        invoiceDayOfWeek < 1 ||
        invoiceDayOfWeek > 7)
    ) {
      return res.status(400).json({
        error: "Invoice day of week must be between 1 and 7.",
      });
    }

    if (
      invoiceDayOfMonth !== undefined &&
      (!Number.isInteger(invoiceDayOfMonth) ||
        invoiceDayOfMonth < 1 ||
        invoiceDayOfMonth > 28)
    ) {
      return res.status(400).json({
        error: "Invoice day of month must be between 1 and 28.",
      });
    }

    if (
      creditLimit !== undefined &&
      creditLimit !== null &&
      creditLimit.lessThan(0)
    ) {
      return res.status(400).json({
        error: "Credit limit cannot be negative.",
      });
    }

    const customerUpdate = {
      where: {
        id: req.params.id,
      },
      data: {
        accountType: accountTypeValue
          ? (accountTypeValue as AccountType)
          : undefined,

        accountStatus: accountStatusValue
          ? (accountStatusValue as AccountStatus)
          : undefined,

        companyName:
          req.body.companyName !== undefined
            ? getOptionalString(req.body.companyName)
            : undefined,

        name:
          req.body.name !== undefined
            ? getString(req.body.name)
            : undefined,

        email:
          req.body.email !== undefined
            ? getString(req.body.email).toLowerCase()
            : undefined,

        username:
          req.body.username !== undefined
            ? getOptionalString(req.body.username)?.toLowerCase() || null
            : undefined,

        phone:
          req.body.phone !== undefined
            ? getOptionalString(req.body.phone)
            : undefined,

        legalEntity:
          req.body.legalEntity !== undefined
            ? getOptionalString(req.body.legalEntity)
            : undefined,

        tradingName:
          req.body.tradingName !== undefined
            ? getOptionalString(req.body.tradingName)
            : undefined,

        companyRegistrationNumber:
          req.body.companyRegistrationNumber !== undefined
            ? getOptionalString(req.body.companyRegistrationNumber)
            : undefined,

        vatNumber:
          req.body.vatNumber !== undefined
            ? getOptionalString(req.body.vatNumber)
            : undefined,

        businessType:
          req.body.businessType !== undefined
            ? getOptionalString(req.body.businessType)
            : undefined,

        industry:
          req.body.industry !== undefined
            ? getOptionalString(req.body.industry)
            : undefined,

        companyWebsite:
          req.body.companyWebsite !== undefined
            ? getOptionalString(req.body.companyWebsite)
            : undefined,

        firstName:
          req.body.firstName !== undefined
            ? getOptionalString(req.body.firstName)
            : undefined,

        lastName:
          req.body.lastName !== undefined
            ? getOptionalString(req.body.lastName)
            : undefined,

        jobTitle:
          req.body.jobTitle !== undefined
            ? getOptionalString(req.body.jobTitle)
            : undefined,

        accountsEmail:
          req.body.accountsEmail !== undefined
            ? getOptionalString(req.body.accountsEmail)?.toLowerCase() || null
            : undefined,

        alternativeContactNumber:
          req.body.alternativeContactNumber !== undefined
            ? getOptionalString(req.body.alternativeContactNumber)
            : undefined,

        mainContactName:
          req.body.mainContactName !== undefined
            ? getOptionalString(req.body.mainContactName)
            : undefined,

        registeredAddressLine1:
          req.body.registeredAddressLine1 !== undefined
            ? getOptionalString(req.body.registeredAddressLine1)
            : undefined,

        registeredAddressLine2:
          req.body.registeredAddressLine2 !== undefined
            ? getOptionalString(req.body.registeredAddressLine2)
            : undefined,

        registeredTownCity:
          req.body.registeredTownCity !== undefined
            ? getOptionalString(req.body.registeredTownCity)
            : undefined,

        registeredCounty:
          req.body.registeredCounty !== undefined
            ? getOptionalString(req.body.registeredCounty)
            : undefined,

        registeredPostcode:
          req.body.registeredPostcode !== undefined
            ? getOptionalString(req.body.registeredPostcode)
            : undefined,

        registeredCountry:
          req.body.registeredCountry !== undefined
            ? getOptionalString(req.body.registeredCountry)
            : undefined,

        tradingAddressDifferent:
          req.body.tradingAddressDifferent !== undefined
            ? getBoolean(req.body.tradingAddressDifferent)
            : undefined,

        tradingAddressLine1:
          req.body.tradingAddressLine1 !== undefined
            ? getOptionalString(req.body.tradingAddressLine1)
            : undefined,

        tradingAddressLine2:
          req.body.tradingAddressLine2 !== undefined
            ? getOptionalString(req.body.tradingAddressLine2)
            : undefined,

        tradingTownCity:
          req.body.tradingTownCity !== undefined
            ? getOptionalString(req.body.tradingTownCity)
            : undefined,

        tradingCounty:
          req.body.tradingCounty !== undefined
            ? getOptionalString(req.body.tradingCounty)
            : undefined,

        tradingPostcode:
          req.body.tradingPostcode !== undefined
            ? getOptionalString(req.body.tradingPostcode)
            : undefined,

        tradingCountry:
          req.body.tradingCountry !== undefined
            ? getOptionalString(req.body.tradingCountry)
            : undefined,

        estimatedShipmentsPerMonth:
          req.body.estimatedShipmentsPerMonth !== undefined
            ? getOptionalString(req.body.estimatedShipmentsPerMonth)
            : undefined,

        typicalShipmentType:
          req.body.typicalShipmentType !== undefined
            ? getOptionalString(req.body.typicalShipmentType)
            : undefined,

        internalNote:
          req.body.internalNote !== undefined
            ? getOptionalString(req.body.internalNote)
            : undefined,

        billingProfile: {
          upsert: {
            create: {
              paymentMode:
                billingPaymentMode ??
                (nextAccountType === AccountType.TRADE
                  ? BillingPaymentMode.PAY_LATER
                  : BillingPaymentMode.PAY_NOW),

              invoiceMode: BillingInvoiceMode.PER_BOOKING,

              billingFrequency: nextAccountType === AccountType.TRADE ? BillingFrequency.MONTHLY : BillingFrequency.PER_BOOKING,

              invoiceDayOfWeek:
                billingFrequency === BillingFrequency.WEEKLY
                  ? invoiceDayOfWeek ?? null
                  : null,

              invoiceDayOfMonth:
                billingFrequency === BillingFrequency.MONTHLY
                  ? invoiceDayOfMonth ?? null
                  : null,

              paymentTermsDays,

              accountsEmail:
                billingAccountsEmail ?? nextAccountsEmail,

              poRequired:
                req.body.poRequired !== undefined
                  ? getBoolean(req.body.poRequired)
                  : false,

              creditLimit:
                creditLimit !== undefined
                  ? creditLimit
                  : nextAccountType === AccountType.TRADE
                    ? new Prisma.Decimal(2500)
                    : null,

              creditFacilityOnHold: false,

              holdReason:
                req.body.holdReason !== undefined
                  ? getOptionalString(req.body.holdReason)
                  : null,
            },

            update: {
              paymentMode: billingPaymentMode,

              invoiceMode: BillingInvoiceMode.PER_BOOKING,

              billingFrequency: nextAccountType === AccountType.TRADE ? BillingFrequency.MONTHLY : BillingFrequency.PER_BOOKING,

              invoiceDayOfWeek:
                req.body.billingFrequency !== undefined ||
                req.body.invoiceDayOfWeek !== undefined
                  ? billingFrequency === BillingFrequency.WEEKLY
                    ? invoiceDayOfWeek ?? null
                    : null
                  : undefined,

              invoiceDayOfMonth:
                req.body.billingFrequency !== undefined ||
                req.body.invoiceDayOfMonth !== undefined
                  ? billingFrequency === BillingFrequency.MONTHLY
                    ? invoiceDayOfMonth ?? null
                    : null
                  : undefined,

              paymentTermsDays,

              accountsEmail: billingAccountsEmail,

              poRequired:
                req.body.poRequired !== undefined
                  ? getBoolean(req.body.poRequired)
                  : undefined,

              creditLimit,

              creditFacilityOnHold:
                req.body.creditFacilityOnHold !== undefined
                  ? getBoolean(req.body.creditFacilityOnHold)
                  : undefined,

              holdReason:
                req.body.holdReason !== undefined
                  ? getOptionalString(req.body.holdReason)
                  : undefined,
            },
          },
        },

        tradeAccount:
          nextAccountType === AccountType.TRADE
            ? {
                upsert: {
                  create: {
                    companyName: nextCompanyName || nextName,

                    tradingName:
                      req.body.tradingName !== undefined
                        ? getOptionalString(req.body.tradingName)
                        : existingCustomer.tradingName,

                    companyRegistrationNumber:
                      req.body.companyRegistrationNumber !== undefined
                        ? getOptionalString(
                            req.body.companyRegistrationNumber,
                          )
                        : existingCustomer.companyRegistrationNumber,

                    vatNumber:
                      req.body.vatNumber !== undefined
                        ? getOptionalString(req.body.vatNumber)
                        : existingCustomer.vatNumber,

                    registeredAddressLine1:
                      req.body.registeredAddressLine1 !== undefined
                        ? getOptionalString(req.body.registeredAddressLine1)
                        : existingCustomer.registeredAddressLine1,

                    registeredAddressLine2:
                      req.body.registeredAddressLine2 !== undefined
                        ? getOptionalString(req.body.registeredAddressLine2)
                        : existingCustomer.registeredAddressLine2,

                    registeredTownCity:
                      req.body.registeredTownCity !== undefined
                        ? getOptionalString(req.body.registeredTownCity)
                        : existingCustomer.registeredTownCity,

                    registeredCounty:
                      req.body.registeredCounty !== undefined
                        ? getOptionalString(req.body.registeredCounty)
                        : existingCustomer.registeredCounty,

                    registeredPostcode:
                      req.body.registeredPostcode !== undefined
                        ? getOptionalString(req.body.registeredPostcode)
                        : existingCustomer.registeredPostcode,

                    registeredCountry:
                      req.body.registeredCountry !== undefined
                        ? getOptionalString(req.body.registeredCountry)
                        : existingCustomer.registeredCountry,

                    tradingAddressDifferent:
                      req.body.tradingAddressDifferent !== undefined
                        ? getBoolean(req.body.tradingAddressDifferent)
                        : existingCustomer.tradingAddressDifferent,

                    tradingAddressLine1:
                      req.body.tradingAddressLine1 !== undefined
                        ? getOptionalString(req.body.tradingAddressLine1)
                        : existingCustomer.tradingAddressLine1,

                    tradingAddressLine2:
                      req.body.tradingAddressLine2 !== undefined
                        ? getOptionalString(req.body.tradingAddressLine2)
                        : existingCustomer.tradingAddressLine2,

                    tradingTownCity:
                      req.body.tradingTownCity !== undefined
                        ? getOptionalString(req.body.tradingTownCity)
                        : existingCustomer.tradingTownCity,

                    tradingCounty:
                      req.body.tradingCounty !== undefined
                        ? getOptionalString(req.body.tradingCounty)
                        : existingCustomer.tradingCounty,

                    tradingPostcode:
                      req.body.tradingPostcode !== undefined
                        ? getOptionalString(req.body.tradingPostcode)
                        : existingCustomer.tradingPostcode,

                    tradingCountry:
                      req.body.tradingCountry !== undefined
                        ? getOptionalString(req.body.tradingCountry)
                        : existingCustomer.tradingCountry,

                    accountsContactName:
                      nextMainContactName || nextName,

                    accountsEmail: nextAccountsEmail,

                    accountsPhone: nextPhone,

                    primaryFirstName:
                      req.body.firstName !== undefined
                        ? getOptionalString(req.body.firstName)
                        : existingCustomer.firstName,

                    primaryLastName:
                      req.body.lastName !== undefined
                        ? getOptionalString(req.body.lastName)
                        : existingCustomer.lastName,

                    primaryEmail:
                      req.body.email !== undefined
                        ? getString(req.body.email).toLowerCase()
                        : existingCustomer.email,

                    primaryMobile: nextPhone,
                  },

                  update: {
                    companyName: nextCompanyName || nextName,

                    tradingName:
                      req.body.tradingName !== undefined
                        ? getOptionalString(req.body.tradingName)
                        : undefined,

                    companyRegistrationNumber:
                      req.body.companyRegistrationNumber !== undefined
                        ? getOptionalString(
                            req.body.companyRegistrationNumber,
                          )
                        : undefined,

                    vatNumber:
                      req.body.vatNumber !== undefined
                        ? getOptionalString(req.body.vatNumber)
                        : undefined,

                    accountsContactName:
                      nextMainContactName || nextName,

                    accountsEmail: nextAccountsEmail,

                    accountsPhone: nextPhone,

                    primaryEmail:
                      req.body.email !== undefined
                        ? getString(req.body.email).toLowerCase()
                        : undefined,

                    primaryMobile: nextPhone,

                    creditLimit:
                      creditLimit !== undefined && creditLimit !== null
                        ? creditLimit
                        : undefined,

                    paymentTermsDays,

                    creditFacilityOnHold:
                      req.body.creditFacilityOnHold !== undefined
                        ? getBoolean(req.body.creditFacilityOnHold)
                        : undefined,

                    creditHoldReason:
                      req.body.holdReason !== undefined
                        ? getOptionalString(req.body.holdReason)
                        : undefined,
                  },
                },
              }
            : undefined,
      },

      select: customerSelect(),
    } satisfies Prisma.UserUpdateArgs;

    const updatedCustomer = commercialTariffId === undefined
      ? await prisma.user.update(customerUpdate)
      : await prisma.$transaction(async (tx) => {
          const customer = await tx.user.update(customerUpdate);
          const customerId = existingCustomer.id;
          if (commercialTariffId === null) {
            await tx.commercialTariffAssignment.deleteMany({ where: { customerId } });
            return { ...customer, commercialTariffAssignment: null };
          }
          const commercialTariffAssignment = await tx.commercialTariffAssignment.upsert({
            where: { customerId },
            create: { customerId, tariffId: commercialTariffId },
            update: { tariffId: commercialTariffId },
            select: commercialTariffAssignmentSelect,
          });
          return { ...customer, commercialTariffAssignment };
        });

    res.json({
      success: true,
      customer: updatedCustomer,
    });
  } catch (error) {
    console.error("Admin customer update error:", error);

    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        error: "A customer record already uses one of these unique values.",
      });
    }

    res.status(500).json({
      error: "Unable to update customer account.",
    });
  }
});


router.delete("/:id", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const existingCustomer = await prisma.user.findUnique({
      where: {
        id: req.params.id,
      },
      select: {
        id: true,
      },
    });

    if (!existingCustomer) {
      return res.status(404).json({
        error: "Customer account not found.",
      });
    }

    const archived = await prisma.$transaction(transaction => archiveAndDeleteCustomer(transaction, existingCustomer.id), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return res.json({
      success: true,
      message: "Customer account deleted. Historical records are isolated and retained for five years.",
      ...archived,
    });
  } catch (error) {
    console.error("Admin customer deletion error:", error);

    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2003"
    ) {
      return res.status(409).json({
        error:
          "This customer account still has a linked record that prevents deletion.",
      });
    }

    return res.status(500).json({
      error: "Unable to delete customer account.",
    });
  }
});

export default router;