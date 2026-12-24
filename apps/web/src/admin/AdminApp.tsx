import { type ComponentType, lazy, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';

import { AdminShell } from './AdminShell';
import { CashMoved } from './cash/moved';
import { MovedTo } from './finance/moved';
import { ChecklistsMoved, UpkeepMoved, UpkeepTaskMoved } from './upkeep/moved';
import { ModuleGate, NoAccess, Require } from './guards';
import { ModulePage } from './components/ModulePage';
import { ControlHome, MasterControl } from './control/MasterControl';
import { moduleOfTab, navItemFor, type Requirement } from './nav';
import type { ModuleKey } from '../data/modules';
import { MOVED, paths } from '../paths';
import { AppearanceSettings } from '../shared/AppearanceSettings';
import { track } from '../shared/loadingBar';
import { addRoutePatterns } from '../shared/reportError';
import { t } from '../strings';

/** A page loaded on first visit (each page is its own chunk); the top loading bar shows while its code arrives. */
const lazyPage = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(() => track(load()).then((m) => ({ default: m[name] })));

const AuditPage = lazyPage(() => import('./organization/Audit'), 'AuditPage');
const BookDetailPage = lazyPage(() => import('./catalogue/BookDetail'), 'BookDetailPage');
const BulkAddBooksPage = lazyPage(() => import('./catalogue/BulkAddBooks'), 'BulkAddBooksPage');
const CataloguePage = lazyPage(() => import('./catalogue/Catalogue'), 'CataloguePage');
const DepositApprovalsPage = lazyPage(() => import('./members/DepositApprovals'), 'DepositApprovalsPage');
const DeskPage = lazyPage(() => import('./circulation/Desk'), 'DeskPage');
const ScanPage = lazyPage(() => import('./circulation/ScanPage'), 'ScanPage');
const CopyDetailPage = lazyPage(() => import('./inventory/Inventory'), 'CopyDetailPage');
const InventoryPage = lazyPage(() => import('./inventory/Inventory'), 'InventoryPage');
const LabelsPage = lazyPage(() => import('./inventory/Inventory'), 'LabelsPage');
const ShelvePage = lazyPage(() => import('./inventory/Shelve'), 'ShelvePage');
const MemberDetailPage = lazyPage(() => import('./members/MemberDetail'), 'MemberDetailPage');
const MembersPage = lazyPage(() => import('./members/Members'), 'MembersPage');
const PaymentsPage = lazyPage(() => import('./members/Payments'), 'PaymentsPage');
const PlansPage = lazyPage(() => import('./members/Plans'), 'PlansPage');
const ReservationsPage = lazyPage(() => import('./circulation/Reservations'), 'ReservationsPage');
const TransfersPage = lazyPage(() => import('./circulation/Transfers'), 'TransfersPage');
const DeliveriesPage = lazyPage(() => import('./circulation/Deliveries'), 'DeliveriesPage');
const MyDeliveriesPage = lazyPage(() => import('./circulation/Deliveries'), 'MyDeliveriesPage');
const DeliverySettingsPage = lazyPage(() => import('./organization/DeliverySettings'), 'DeliverySettingsPage');
const RolesPage = lazyPage(() => import('./control/Roles'), 'RolesPage');
const BrandingPage = lazyPage(() => import('./control/Branding'), 'BrandingPage');
// Takes the section it shows (the one lazy page with props).
const ControlSectionPage = lazy(() => track(import('./control/ControlSection')).then((m) => ({ default: m.ControlSectionPage })));
const ShelvesPage = lazyPage(() => import('./masterData/Shelves'), 'ShelvesPage');
const CatalogueListsPage = lazyPage(() => import('./masterData/CatalogueLists'), 'CatalogueListsPage');
const LibraryRulesPage = lazyPage(() => import('./control/LibraryRules'), 'LibraryRulesPage');
const ModulesPage = lazyPage(() => import('./control/Modules'), 'ModulesPage');
const VersionsPage = lazyPage(() => import('./control/Versions'), 'VersionsPage');
const SpeedPage = lazyPage(() => import('./control/Speed'), 'SpeedPage');
const LeftoverFilesPage = lazyPage(() => import('./control/LeftoverFiles'), 'LeftoverFilesPage');
const NotificationsPage = lazyPage(() => import('./control/Notifications'), 'NotificationsPage');
const EmailPage = lazyPage(() => import('./control/Email'), 'EmailPage');
const HelpPage = lazyPage(() => import('./help/HelpPage'), 'HelpPage');
const TrainingPage = lazyPage(() => import('./help/TrainingPage'), 'TrainingPage');
const ImportPage = lazyPage(() => import('./organization/Import'), 'ImportPage');
const BranchesPage = lazyPage(() => import('./organization/Branches'), 'BranchesPage');
const DashboardPage = lazyPage(() => import('./dashboard/Dashboard'), 'DashboardPage');
const DepartmentsPage = lazyPage(() => import('./organization/Departments'), 'DepartmentsPage');
const AttendancePage = lazyPage(() => import('./people/Attendance'), 'AttendancePage');
const DocumentsPage = lazyPage(() => import('./people/Documents'), 'DocumentsPage');
const OfferLettersPage = lazyPage(() => import('./people/OfferLetters'), 'OfferLettersPage');
const LeavePage = lazyPage(() => import('./people/Leave'), 'LeavePage');
const MyAttendancePage = lazyPage(() => import('./people/MyAttendance'), 'MyAttendancePage');
const DevicesPage = lazyPage(() => import('./organization/Devices'), 'DevicesPage');
const MyLeavePage = lazyPage(() => import('./people/MyLeave'), 'MyLeavePage');
const MyPayslipsPage = lazyPage(() => import('./people/MyPayslips'), 'MyPayslipsPage');
const MyProfilePage = lazyPage(() => import('./people/MyProfile'), 'MyProfilePage');
const MyOnboardingPage = lazyPage(() => import('./people/MyOnboarding'), 'MyOnboardingPage');
const PayrollPage = lazyPage(() => import('./people/Payroll'), 'PayrollPage');
const PeopleOverviewPage = lazyPage(() => import('./people/PeopleOverview'), 'PeopleOverviewPage');
const ReviewDataPage = lazyPage(() => import('./people/ReviewData'), 'ReviewDataPage');
const MembersOverviewPage = lazyPage(() => import('./insights/Overviews'), 'MembersOverviewPage');
const BirthdaysPage = lazyPage(() => import('./records/Birthdays'), 'BirthdaysPage');
const MissingDetailsPage = lazyPage(() => import('./records/MissingDetails'), 'MissingDetailsPage');
const LendingOverviewPage = lazyPage(() => import('./insights/Overviews'), 'LendingOverviewPage');
const CatalogueOverviewPage = lazyPage(() => import('./insights/Overviews'), 'CatalogueOverviewPage');
const BranchReportPage = lazyPage(() => import('./insights/BranchReport'), 'BranchReportPage');
const TargetsPage = lazyPage(() => import('./insights/Targets'), 'TargetsPage');
const EmployeeProfilePage = lazyPage(() => import('./people/EmployeeProfile'), 'EmployeeProfilePage');
const JobSettingsPage = lazyPage(() => import('./people/HrSettings'), 'JobSettingsPage');
const DocumentTypesSettingsPage = lazyPage(() => import('./people/SettingsPages'), 'DocumentTypesSettingsPage');
const LeaveTypesSettingsPage = lazyPage(() => import('./people/SettingsPages'), 'LeaveTypesSettingsPage');
const LeavePoliciesPage = lazyPage(() => import('./people/LeavePolicies'), 'LeavePoliciesPage');
const HolidayCalendarPage = lazyPage(() => import('./people/HolidayCalendar'), 'HolidayCalendarPage');
const LetterTemplatesSettingsPage = lazyPage(() => import('./people/SettingsPages'), 'LetterTemplatesSettingsPage');
const PayrollSettingsPage = lazyPage(() => import('./people/SettingsPages'), 'PayrollSettingsPage');
const WhatsAppPage = lazyPage(() => import('./organization/WhatsApp'), 'WhatsAppPage');
const ScheduleSettingsPage = lazyPage(() => import('./people/SettingsPages'), 'ScheduleSettingsPage');
const PeoplePage = lazyPage(() => import('./people/People'), 'PeoplePage');
const IdCardsPage = lazyPage(() => import('./people/IdCards'), 'IdCardsPage');
const OrganizationsPage = lazyPage(() => import('./organization/Organizations'), 'OrganizationsPage');
const StaffPage = lazyPage(() => import('./organization/Staff'), 'StaffPage');
const WebsiteOverviewPage = lazyPage(() => import('./website/Overview'), 'WebsiteOverviewPage');
const SectionsPage = lazyPage(() => import('./website/Sections'), 'SectionsPage');
const JobsPage = lazyPage(() => import('./website/Collections'), 'JobsPage');
const JobEditorPage = lazyPage(() => import('./website/Collections'), 'JobEditorPage');
const TestimonialsPage = lazyPage(() => import('./website/Collections'), 'TestimonialsPage');
const TestimonialEditorPage = lazyPage(() => import('./website/Collections'), 'TestimonialEditorPage');
const SubmissionsPage = lazyPage(() => import('./website/Submissions'), 'SubmissionsPage');
const SubmissionPage = lazyPage(() => import('./website/Submissions'), 'SubmissionPage');
const CallsPage = lazyPage(() => import('./website/Calls'), 'CallsPage');
const ConnectionsPage = lazyPage(() => import('./website/People'), 'ConnectionsPage');
const AdminsPage = lazyPage(() => import('./website/People'), 'AdminsPage');
const BlogPage = lazyPage(() => import('./website/Blog'), 'BlogPage');
const PostEditorPage = lazyPage(() => import('./website/Blog'), 'PostEditorPage');
const BranchPagesPage = lazyPage(() => import('./website/BranchPages'), 'BranchPagesPage');
const BranchPageEditorPage = lazyPage(() => import('./website/BranchPages'), 'BranchPageEditorPage');
const PromotionsPage = lazyPage(() => import('./website/Promotions'), 'PromotionsPage');
const PromotionEditorPage = lazyPage(() => import('./website/Promotions'), 'PromotionEditorPage');
const CardsPage = lazyPage(() => import('./website/Cards'), 'CardsPage');
const SiteSettingsPage = lazyPage(() => import('./website/Settings'), 'SiteSettingsPage');
const FeedbackPage = lazyPage(() => import('./feedback/FeedbackPage'), 'FeedbackPage');
const AlbumsPage = lazyPage(() => import('./albums/AlbumsPage'), 'AlbumsPage');
const AlbumPage = lazyPage(() => import('./albums/AlbumPage'), 'AlbumPage');
const StockPage = lazyPage(() => import('./stock/StockPage'), 'StockPage');
const IncidentsPage = lazyPage(() => import('./incidents/IncidentsPage'), 'IncidentsPage');
const IncidentPage = lazyPage(() => import('./incidents/IncidentPage'), 'IncidentPage');
const VaultPage = lazyPage(() => import('./vault/VaultPage'), 'VaultPage');
const PrintKitPage = lazyPage(() => import('./printkit/PrintKitPage'), 'PrintKitPage');
const ShopPage = lazyPage(() => import('./shop/ShopPage'), 'ShopPage');
const FeedbackResultsPage = lazyPage(() => import('./feedback/FeedbackResults'), 'FeedbackResultsPage');
const PostersPage = lazyPage(() => import('./feedback/Posters'), 'PostersPage');
const ReviewsPage = lazyPage(() => import('./reviews/ReviewsPage'), 'ReviewsPage');
const EnquiriesPage = lazyPage(() => import('./enquiries/EnquiriesPage'), 'EnquiriesPage');
const EnquiryPage = lazyPage(() => import('./enquiries/EnquiryPage'), 'EnquiryPage');
const EnquiriesOverviewPage = lazyPage(() => import('./enquiries/EnquiriesOverview'), 'EnquiriesOverviewPage');
const EnquirySettingsPage = lazyPage(() => import('./enquiries/EnquirySettings'), 'EnquirySettingsPage');
const FacebookLeadsPage = lazyPage(() => import('./enquiries/FacebookLeads'), 'FacebookLeadsPage');
const CashBookPage = lazyPage(() => import('./cash/CashBook'), 'CashBookPage');
const CashReportsPage = lazyPage(() => import('./cash/CashReports'), 'CashReportsPage');
const CashSettingsPage = lazyPage(() => import('./cash/CashSettings'), 'CashSettingsPage');
const StaffCashPage = lazyPage(() => import('./staffcash/StaffCash'), 'StaffCashPage');
const FinancePage = lazyPage(() => import('./finance/FinancePage'), 'FinancePage');
const TdsPage = lazyPage(() => import('./tds/TdsPage'), 'TdsPage');
const TdsSettingsPage = lazyPage(() => import('./tds/TdsSettings'), 'TdsSettingsPage');
const BankAccountsSettingsPage = lazyPage(() => import('./finance/SettingsTab'), 'BankAccountsSettingsPage');
const ExpensePage = lazyPage(() => import('./expenses/ExpensePage'), 'ExpensePage');
const ExpenseReportsPage = lazyPage(() => import('./expenses/ExpenseReports'), 'ExpenseReportsPage');
const ExpenseSettingsPage = lazyPage(() => import('./expenses/ExpenseSettings'), 'ExpenseSettingsPage');
const PurchaseOrderPage = lazyPage(() => import('./purchasing/PurchaseOrderPage'), 'PurchaseOrderPage');
const PartnersPage = lazyPage(() => import('./members/Partners'), 'PartnersPage');
const PartnerPage = lazyPage(() => import('./members/Partners'), 'PartnerPage');
const MemberLettersPage = lazyPage(() => import('./members/MemberLetters'), 'MemberLettersPage');
const LetterTemplatesPage = lazyPage(() => import('./members/MemberLetters'), 'LetterTemplatesPage');
const MapsPage = lazyPage(() => import('./control/Maps'), 'MapsPage');
const PurchasingReportsPage = lazyPage(() => import('./purchasing/PurchasingReports'), 'PurchasingReportsPage');
const PurchasingSettingsPage = lazyPage(() => import('./purchasing/PurchasingSettings'), 'PurchasingSettingsPage');
const InvoicesPage = lazyPage(() => import('./invoices/InvoicesPage'), 'InvoicesPage');
const GstSettingsPage = lazyPage(() => import('./invoices/GstSettings'), 'GstSettingsPage');
const DiscountsPage = lazyPage(() => import('./invoices/Discounts'), 'DiscountsPage');
const DiscountApprovalsPage = lazyPage(() => import('./invoices/DiscountApprovals'), 'DiscountApprovalsPage');
const OrgChartPage = lazyPage(() => import('./people/OrgChart'), 'OrgChartPage');
const ResignationsPage = lazyPage(() => import('./people/Resignations'), 'ResignationsPage');
const MyResignationPage = lazyPage(() => import('./people/Resignations'), 'MyResignationPage');
const LineSettingsPage = lazyPage(() => import('./people/LineSettings'), 'LineSettingsPage');
const OpeningsPage = lazyPage(() => import('./hiring/Openings'), 'OpeningsPage');
const OpeningPage = lazyPage(() => import('./hiring/Openings'), 'OpeningPage');
const ApplicationPage = lazyPage(() => import('./hiring/Application'), 'ApplicationPage');
const WebsiteApplicationsPage = lazyPage(() => import('./hiring/WebsiteApplications'), 'WebsiteApplicationsPage');
const MyInterviewsPage = lazyPage(() => import('./hiring/MyInterviews'), 'MyInterviewsPage');
const UpkeepPage = lazyPage(() => import('./upkeep/UpkeepPage'), 'UpkeepPage');
const UpkeepTaskPage = lazyPage(() => import('./upkeep/UpkeepTaskPage'), 'UpkeepTaskPage');
const FacilityReportsPage = lazyPage(() => import('./upkeep/ReportsPage'), 'ReportsPage');
const ReportProblemPage = lazyPage(() => import('./upkeep/ReportProblemPage'), 'ReportProblemPage');
const FacilityCompliancePage = lazyPage(() => import('./upkeep/CompliancePage'), 'CompliancePage');
const HandymenPage = lazyPage(() => import('./upkeep/HandymenPage'), 'HandymenPage');
const ChecklistsPage = lazyPage(() => import('./checklists/ChecklistsPage'), 'ChecklistsPage');
const ChecklistSetupPage = lazyPage(() => import('./checklists/ChecklistsPage'), 'ChecklistSetupPage');
const ChecklistRunPage = lazyPage(() => import('./checklists/ChecklistRunPage'), 'ChecklistRunPage');
const CircularsPage = lazyPage(() => import('./circulars/CircularsPage'), 'CircularsPage');
const CircularPage = lazyPage(() => import('./circulars/CircularPage'), 'CircularPage');
const MyCircularsPage = lazyPage(() => import('./circulars/MyCirculars'), 'MyCircularsPage');
const AssetsPage = lazyPage(() => import('./assets/AssetsPage'), 'AssetsPage');
const AssetPage = lazyPage(() => import('./assets/AssetPage'), 'AssetPage');
const AssetReportPage = lazyPage(() => import('./assets/AssetReportPage'), 'AssetReportPage');
const MyAssetsPage = lazyPage(() => import('./assets/MyAssets'), 'MyAssetsPage');

/**
 * Guards a page with the rule of the menu item it belongs to, and with its module's switch where the person works
 * (the server checks both again).
 */
function guard(path: string, page: ReactNode, requires?: Requirement) {
  const item = navItemFor(path);
  return (
    <Require requires={requires ?? item?.page ?? item?.requires ?? null}>
      <ModuleGate module={item?.module}>{page}</ModuleGate>
    </Require>
  );
}

/** A page without a menu item of its own (a record of a list shown in a tab): its rule and its module said here. */
const guardIn = (module: ModuleKey, requires: Requirement, page: ReactNode) => (
  <Require requires={requires}>
    <ModuleGate module={module}>{page}</ModuleGate>
  </Require>
);

/** A page everyone on staff may open (their own records), still behind its module's switch. */
const inModule = (path: string, page: ReactNode) => <ModuleGate module={navItemFor(path)?.module}>{page}</ModuleGate>;

/** Every page of the console, by its address. */
function allRoutes(): [string, ReactNode][] {
  return [
    ...([
      [paths.adminDesk, guard(paths.adminDesk, <DeskPage />)],
      [paths.adminScan, guard(paths.adminScan, <ScanPage />)],
      [paths.adminBooks, guard(paths.adminBooks, <CataloguePage />)],
      [paths.adminBooksBulk, guard(paths.adminBooksBulk, <BulkAddBooksPage />)],
      [paths.adminBook(':bookId'), guard(paths.adminBooks, <BookDetailPage />)],
      [paths.adminInventory, guard(paths.adminInventory, <InventoryPage />)],
      [paths.adminShelve, guard(paths.adminShelve, <ShelvePage />)],
      [paths.adminCopy(':copyId'), guard(paths.adminInventory, <CopyDetailPage />)],
      [paths.adminLabels, guard(paths.adminInventory, <LabelsPage />)],
      [paths.adminReservations, guard(paths.adminReservations, <ReservationsPage />)],
      [paths.adminTransfers, guard(paths.adminTransfers, <TransfersPage />)],
      [paths.opsDeliveries, guard(paths.opsDeliveries, <DeliveriesPage />)],
      [paths.adminMembers, guard(paths.adminMembers, <MembersPage />)],
      [paths.adminMember(':memberId'), guard(paths.adminMembers, <MemberDetailPage />)],
      [paths.adminPartners, guard(paths.adminPartners, <PartnersPage />)],
      [paths.adminPartner(':partnerId'), guard(paths.adminPartners, <PartnerPage />)],
      [paths.adminMemberLetters, guard(paths.adminMemberLetters, <MemberLettersPage />)],
      [paths.adminPlans, guard(paths.adminPlans, <PlansPage />)],
      [paths.adminPayments, guard(paths.adminPayments, <PaymentsPage />)],
      [paths.adminDeposits, guard(paths.adminDeposits, <DepositApprovalsPage />)],
      [paths.adminMembersOverview, guard(paths.adminMembersOverview, <MembersOverviewPage />)],
      [paths.adminBirthdays, guard(paths.adminBirthdays, <BirthdaysPage />)],
      [paths.adminMissingDetails, guard(paths.adminMissingDetails, <MissingDetailsPage />)],
      [paths.adminLendingOverview, guard(paths.adminLendingOverview, <LendingOverviewPage />)],
      [paths.adminCatalogueOverview, guard(paths.adminCatalogueOverview, <CatalogueOverviewPage />)],
      [paths.adminFeedback, guard(paths.adminFeedback, <FeedbackPage />)],
      [paths.adminAlbums, guard(paths.adminAlbums, <AlbumsPage />)],
      [paths.adminAlbum(':albumId'), guard(paths.adminAlbums, <AlbumPage />)],
      [paths.adminStock, guard(paths.adminStock, <StockPage />)],
      // Anyone on staff may be given an incident to handle, whatever their permissions: they open it from its notice,
      // and see the ones they handle under Mine (the server decides what each person sees).
      [paths.adminIncidents, inModule(paths.adminIncidents, <IncidentsPage />)],
      [paths.adminIncident(':incidentId'), inModule(paths.adminIncidents, <IncidentPage />)],
      [paths.adminVault, guard(paths.adminVault, <VaultPage />)],
      [paths.adminPrintKit, guard(paths.adminPrintKit, <PrintKitPage />)],
      [paths.adminShop, guard(paths.adminShop, <ShopPage />)],
      [paths.adminFeedbackForm(':formId'), guard(paths.adminFeedback, <FeedbackResultsPage />)],
      [paths.adminPosters, guard(paths.adminPosters, <PostersPage />)],
      [paths.adminEnquiries, guard(paths.adminEnquiries, <EnquiriesPage />)],
      [paths.adminEnquiry(':enquiryId'), guard(paths.adminEnquiries, <EnquiryPage />)],
      [paths.adminEnquiriesOverview, guard(paths.adminEnquiriesOverview, <EnquiriesOverviewPage />)],
      [paths.adminCash, guard(paths.adminCash, <CashBookPage />)],
      [paths.adminCashReports, guard(paths.adminCashReports, <CashReportsPage />)],
      // The addresses from when it was called the cash book (D130).
      [paths.adminCashOld, <CashMoved to={paths.adminCash} />],
      [paths.adminCashReportsOld, <CashMoved to={paths.adminCashReports} />],
      [paths.adminStaffCash, guard(paths.adminStaffCash, <StaffCashPage />)],
      [paths.adminFinance, guard(paths.adminFinance, <FinancePage />)],
      [paths.adminTds, guard(paths.adminTds, <TdsPage />)],
      // A bill without an order and a purchase order keep their own pages; their lists are tabs of Purchases & payments.
      [paths.adminExpense(':expenseId'), guardIn('expenses', ['expenses.submit', 'expenses.approve', 'expenses.pay'], <ExpensePage />)],
      [paths.adminExpenses, <MovedTo tab="bills" />],
      [paths.adminBillsDue, <MovedTo tab="bills" show="DUE" />],
      [paths.adminExpenseReports, guard(paths.adminExpenseReports, <ExpenseReportsPage />)],
      [paths.adminPurchaseOrders, <MovedTo tab="orders" />],
      [paths.adminPurchaseOrder(':orderId'), guardIn('purchasing', ['purchasing.view', 'purchasing.raise'], <PurchaseOrderPage />)],
      [paths.adminVendors, <MovedTo tab="vendors" />],
      // Facility (docs/FACILITY.md, D162): its tabs, a task's page, and Report a problem; the old addresses open them.
      [paths.opsFacility, guard(paths.opsFacility, <UpkeepPage />)],
      [paths.opsUpkeepTask(':taskId'), guard(paths.opsFacility, <UpkeepTaskPage />)],
      [paths.opsFacilityReports, guard(paths.opsFacilityReports, <FacilityReportsPage />)],
      [paths.opsChecklists, guard(paths.opsChecklists, <ChecklistsPage />)],
      [paths.opsFacilityCompliance, guard(paths.opsFacilityCompliance, <FacilityCompliancePage />)],
      [paths.opsChecklistSetup, guard(paths.opsChecklistSetup, <ChecklistSetupPage />)],
      [paths.opsHandymen, guard(paths.opsHandymen, <HandymenPage />)],
      [paths.opsReportProblem, guard(paths.opsReportProblem, <ReportProblemPage />)],
      [paths.opsChecklistRun(':runId'), guard(paths.opsChecklists, <ChecklistRunPage />)],
      [paths.opsUpkeepOld, <UpkeepMoved />],
      [paths.opsUpkeepTaskOld(':taskId'), <UpkeepTaskMoved />],
      [paths.opsChecklistsOld, <ChecklistsMoved />],
      [paths.opsAssets, guard(paths.opsAssets, <AssetsPage />)],
      [paths.opsAsset(':assetId'), guard(paths.opsAssets, <AssetPage />)],
      [paths.opsAssetReport, guard(paths.opsAssetReport, <AssetReportPage />)],
      [paths.adminCirculars, guard(paths.adminCirculars, <CircularsPage />)],
      [paths.adminCircular(':circularId'), guard(paths.adminCirculars, <CircularPage />)],
      [paths.adminVendorBills, <MovedTo tab="bills" />],
      [paths.adminPurchasingReports, guard(paths.adminPurchasingReports, <PurchasingReportsPage />)],
      [paths.adminInvoices, guard(paths.adminInvoices, <InvoicesPage />)],
      [paths.adminDiscounts, guard(paths.adminDiscounts, <DiscountsPage />)],
      [paths.adminDiscountApprovals, guard(paths.adminDiscountApprovals, <DiscountApprovalsPage />)],
    ] as [string, ReactNode][]),
    ...([
      [paths.adminMyAttendance, inModule(paths.adminMyAttendance, <MyAttendancePage />)],
      [paths.adminMyOnboarding, inModule(paths.adminMyOnboarding, <MyOnboardingPage />)],
      [paths.adminMyLeave, inModule(paths.adminMyLeave, <MyLeavePage />)],
      [paths.adminMyPayslips, inModule(paths.adminMyPayslips, <MyPayslipsPage />)],
      [paths.adminMyResignation, inModule(paths.adminMyResignation, <MyResignationPage />)],
      [paths.adminMyCirculars, inModule(paths.adminMyCirculars, <MyCircularsPage />)],
      [paths.adminMyAssets, inModule(paths.adminMyAssets, <MyAssetsPage />)],
      [paths.adminMyInterviews, inModule(paths.adminMyInterviews, <MyInterviewsPage />)],
      [paths.adminMyDeliveries, guard(paths.adminMyDeliveries, <MyDeliveriesPage />)],
      [paths.adminHelp, guard(paths.adminHelp, <HelpPage />)],
      [paths.adminTraining, guard(paths.adminTraining, <TrainingPage />)],
      [
        paths.adminAppearance,
        <>
          <header className="page-header">
            <h1>{t.navAppearance}</h1>
            <p className="muted">{t.apIntro}</p>
          </header>
          <AppearanceSettings />
        </>,
      ],
    ] as [string, ReactNode][]),
    ...([
      [paths.adminOrgs, guard(paths.adminOrgs, <OrganizationsPage />)],
      [paths.adminBranches, guard(paths.adminBranches, <BranchesPage />)],
      [paths.adminDepartments, guard(paths.adminDepartments, <DepartmentsPage />)],
      [paths.adminStaff, guard(paths.adminStaff, <StaffPage />)],
      [paths.adminImport, guard(paths.adminImport, <ImportPage />)],
      [paths.adminPeopleOverview, guard(paths.adminPeopleOverview, <PeopleOverviewPage />)],
      [paths.adminPeopleReview, guard(paths.adminPeopleReview, <ReviewDataPage />)],
      [paths.adminPeople, guard(paths.adminPeople, <PeoplePage />)],
      [paths.adminIdCards, guard(paths.adminIdCards, <IdCardsPage />)],
      [paths.adminEmployee(':employeeId'), guard(paths.adminPeople, <EmployeeProfilePage />)],
      [paths.adminOrgChart, guard(paths.adminOrgChart, <OrgChartPage />)],
      // Open to everyone on staff: a manager sees their own people's resignations (the page asks for the rest).
      [paths.adminResignations, inModule(paths.adminResignations, <ResignationsPage />)],
      [paths.adminHiring, guard(paths.adminHiring, <OpeningsPage />)],
      [paths.adminOpening(':openingId'), guard(paths.adminHiring, <OpeningPage />)],
      [paths.adminApplication(':applicationId'), guard(paths.adminHiring, <ApplicationPage />)],
      [paths.adminHiringWebsite, guard(paths.adminHiringWebsite, <WebsiteApplicationsPage />)],
      [paths.adminDocuments, guard(paths.adminDocuments, <DocumentsPage />)],
      [paths.adminOffers, guard(paths.adminOffers, <OfferLettersPage />)],
      [paths.adminAttendance, guard(paths.adminAttendance, <AttendancePage />)],
      [paths.adminHolidayCalendar, guard(paths.adminHolidayCalendar, <HolidayCalendarPage />)],
      [paths.adminDevices, guard(paths.adminDevices, <DevicesPage />)],
      // Where the kiosks were until 2026-12-22 (links in older notices and bookmarks).
      [paths.adminKiosks, <CashMoved to={paths.adminDevices} />],
      [paths.adminLeave, guard(paths.adminLeave, <LeavePage />)],
      [paths.adminPayroll, guard(paths.adminPayroll, <PayrollPage />)],
      [paths.adminHrSettings, guard(paths.adminHrSettings, <JobSettingsPage />)],
      [paths.adminSettingsSchedule, guard(paths.adminSettingsSchedule, <ScheduleSettingsPage />)],
      [paths.adminSettingsLeave, guard(paths.adminSettingsLeave, <LeaveTypesSettingsPage />)],
      [paths.adminSettingsLeavePolicies, guard(paths.adminSettingsLeavePolicies, <LeavePoliciesPage />)],
      [paths.adminSettingsLines, guard(paths.adminSettingsLines, <LineSettingsPage />)],
      [paths.adminSettingsDocuments, guard(paths.adminSettingsDocuments, <DocumentTypesSettingsPage />)],
      [paths.adminSettingsLetters, guard(paths.adminSettingsLetters, <LetterTemplatesSettingsPage />)],
      [paths.adminSettingsPayroll, guard(paths.adminSettingsPayroll, <PayrollSettingsPage />)],
      [paths.adminSettingsWhatsApp, guard(paths.adminSettingsWhatsApp, <WhatsAppPage />)],
      [paths.adminSettingsDelivery, guard(paths.adminSettingsDelivery, <DeliverySettingsPage />)],
      [paths.adminSettingsEnquiries, guard(paths.adminSettingsEnquiries, <EnquirySettingsPage />)],
      [paths.adminSettingsExpenses, guard(paths.adminSettingsExpenses, <ExpenseSettingsPage />)],
      [paths.adminSettingsCash, guard(paths.adminSettingsCash, <CashSettingsPage />)],
      [paths.adminSettingsBankAccounts, guard(paths.adminSettingsBankAccounts, <BankAccountsSettingsPage />)],
      [paths.adminSettingsTds, guard(paths.adminSettingsTds, <TdsSettingsPage />)],
      [paths.adminSettingsPurchasing, guard(paths.adminSettingsPurchasing, <PurchasingSettingsPage />)],
      [paths.adminSettingsInvoices, guard(paths.adminSettingsInvoices, <GstSettingsPage />)],
      [paths.adminFacebookLeads, guard(paths.adminFacebookLeads, <FacebookLeadsPage />)],
      // Master Control (D95): its start opens the first section the person may change; its own sections are rows.
      [paths.adminSettings, <ControlHome />],
      [paths.adminSettingsOrganisation, guard(paths.adminSettingsOrganisation, <ControlSectionPage section="organisation" />)],
      [paths.adminSettingsSecurity, guard(paths.adminSettingsSecurity, <ControlSectionPage section="security" />)],
      [paths.adminSettingsApps, guard(paths.adminSettingsApps, <ControlSectionPage section="externalApps" />)],
      [paths.adminSettingsIncidents, guard(paths.adminSettingsIncidents, <ControlSectionPage section="incidents" />)],
      [paths.adminSettingsEnquiryLists, guard(paths.adminSettingsEnquiryLists, <ControlSectionPage section="enquiryLists" />)],
      [paths.adminSettingsPrintKit, guard(paths.adminSettingsPrintKit, <ControlSectionPage section="printKit" />)],
      [paths.adminSettingsGstRates, guard(paths.adminSettingsGstRates, <ControlSectionPage section="gstRates" />)],
      [paths.adminSettingsStaff, guard(paths.adminSettingsStaff, <ControlSectionPage section="staff" />)],
      [paths.adminSettingsFacility, guard(paths.adminSettingsFacility, <ControlSectionPage section="facility" />)],
      [paths.adminShelves, guard(paths.adminShelves, <ShelvesPage />)],
      [paths.adminCatalogueLists, guard(paths.adminCatalogueLists, <CatalogueListsPage />)],
      [paths.adminBranding, guard(paths.adminBranding, <BrandingPage />)],
      [paths.adminRoles, guard(paths.adminRoles, <RolesPage />)],
      [paths.adminLibraryRules, guard(paths.adminLibraryRules, <LibraryRulesPage />)],
      [paths.adminModules, guard(paths.adminModules, <ModulesPage />)],
      [paths.adminNotifications, guard(paths.adminNotifications, <NotificationsPage />)],
      [paths.adminEmail, guard(paths.adminEmail, <EmailPage />)],
      [paths.adminMaps, guard(paths.adminMaps, <MapsPage />)],
      [paths.adminSettingsMemberLetters, guard(paths.adminSettingsMemberLetters, <LetterTemplatesPage />)],
      [paths.adminTargets, guard(paths.adminTargets, <TargetsPage />)],
      [paths.adminBranchReport, guard(paths.adminBranchReport, <BranchReportPage />)],
      [paths.adminReviews, guard(paths.adminReviews, <ReviewsPage />)],
      [paths.adminVersions, guard(paths.adminVersions, <VersionsPage />)],
      [paths.adminSpeed, guard(paths.adminSpeed, <SpeedPage />)],
      [paths.adminLeftoverFiles, guard(paths.adminLeftoverFiles, <LeftoverFilesPage />)],
      [paths.adminAudit, guard(paths.adminAudit, <AuditPage />)],
    ] as [string, ReactNode][]),
    ...([
      [paths.adminWebsiteSettings, guard(paths.adminWebsiteSettings, <SiteSettingsPage />)],
      [paths.adminWebsiteSections, guard(paths.adminWebsiteSections, <SectionsPage />)],
      [paths.adminWebsiteBranches, guard(paths.adminWebsiteBranches, <BranchPagesPage />)],
      [paths.adminWebsiteBranch(':orgId', ':branchId'), guard(paths.adminWebsiteBranches, <BranchPageEditorPage />)],
      [paths.adminWebsitePromotions, guard(paths.adminWebsitePromotions, <PromotionsPage />)],
      [paths.adminWebsitePromotion(':promotionId'), guard(paths.adminWebsitePromotions, <PromotionEditorPage />)],
      [paths.adminWebsiteJobs, guard(paths.adminWebsiteJobs, <JobsPage />)],
      [paths.adminWebsiteJob(':jobId'), guard(paths.adminWebsiteJobs, <JobEditorPage />)],
      [paths.adminWebsiteBlog, guard(paths.adminWebsiteBlog, <BlogPage />)],
      [paths.adminWebsitePost(':postId'), guard(paths.adminWebsiteBlog, <PostEditorPage />)],
      [paths.adminWebsiteCards, guard(paths.adminWebsiteCards, <CardsPage />)],
      [paths.adminWebsiteTestimonials, guard(paths.adminWebsiteTestimonials, <TestimonialsPage />)],
      [paths.adminWebsiteTestimonial(':testimonialId'), guard(paths.adminWebsiteTestimonials, <TestimonialEditorPage />)],
      [paths.adminWebsiteSubmissions, guard(paths.adminWebsiteSubmissions, <SubmissionsPage />)],
      [paths.adminWebsiteSubmission(':submissionId'), guard(paths.adminWebsiteSubmissions, <SubmissionPage />)],
      [paths.adminWebsiteCalls, guard(paths.adminWebsiteCalls, <CallsPage />)],
      [paths.adminWebsiteConnections, guard(paths.adminWebsiteConnections, <ConnectionsPage />)],
      [paths.adminWebsiteAdmins, guard(paths.adminWebsiteAdmins, <AdminsPage />)],
    ] as [string, ReactNode][]),
  ];
}

/** The section start pages the shell shows itself, by their address. */
function homeRoutes(): [string, ReactNode][] {
  return [
    [paths.admin, <DashboardPage />],
    [paths.web, guard(paths.adminWebsite, <WebsiteOverviewPage />)],
    [paths.staff, <MyProfilePage />],
  ];
}

/** The address pattern of every console page ("/ops/members/:memberId"). */
export const consolePatterns = (): string[] => [...homeRoutes(), ...allRoutes()].map(([path]) => path);

// The app's route table (routes.tsx) knows only the console's sections ("/ops/*"): an error report names the page
// that failed by its own pattern once this chunk has loaded (shared/reportError.ts).
addRoutePatterns(consolePatterns());

/** The old address of a page that moved (paths.ts `MOVED`): opens the new one, keeping what followed the "?". */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

/**
 * The staff console (lazy-loaded chunk): one shell with one menu (nav.ts) for every staff page. Each page is guarded
 * by the rule of its menu item; the server enforces the real permission regardless. A module's tabs share its page
 * (ModulePage, D93), which stays on screen while one tab gives way to another; Master Control's sections share its
 * page the same way (D95).
 */
export default function AdminApp() {
  const rel = (path: string) => path.replace(/^\//, '');
  const modules = new Map<string, [string, ReactNode][]>();
  const pages: [string, ReactNode][] = [];
  for (const route of [...homeRoutes(), ...allRoutes()]) {
    // Master Control's start page is drawn inside it too (it moves on to a section).
    const module = route[0] === paths.adminSettings ? 'control' : moduleOfTab(route[0])?.id;
    if (module) modules.set(module, [...(modules.get(module) ?? []), route]);
    else pages.push(route);
  }
  return (
    <Routes>
      <Route element={<AdminShell />}>
        {pages.map(([path, element]) => (
          <Route key={path} path={rel(path)} element={element} />
        ))}
        {[...modules].map(([id, tabs]) => (
          <Route key={`module:${id}`} element={id === 'control' ? <MasterControl /> : <ModulePage id={id} />}>
            {tabs.map(([path, element]) => (
              <Route key={path} path={rel(path)} element={element} />
            ))}
          </Route>
        ))}
        {Object.entries(MOVED).map(([from, to]) => (
          <Route key={from} path={rel(from)} element={<Moved to={to} />} />
        ))}
        <Route path="*" element={<NoAccess />} />
      </Route>
    </Routes>
  );
}
