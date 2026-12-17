-----------------------------------------------------------------------------
--
--  Logical unit: WidgetOrder
--  Component:    WIDGET
--
-----------------------------------------------------------------------------

-------------------- PUBLIC DECLARATIONS ------------------------------------

max_qty_ CONSTANT NUMBER := 100;

-------------------- LU SPECIFIC IMPLEMENTATION METHODS ---------------------

PROCEDURE Forward_Only___ (
   order_no_ IN VARCHAR2 );

@Override
PROCEDURE Check_Insert___ (
   newrec_ IN OUT widget_order_tab%ROWTYPE,
   indrec_ IN OUT Indicator_Rec,
   attr_   IN OUT VARCHAR2 )
IS
   PROCEDURE Nested_Helper (
      x_ IN NUMBER )
   IS
   BEGIN
      NULL;
   END Nested_Helper;
BEGIN
   super(newrec_, indrec_, attr_);
END Check_Insert___;

/*
PROCEDURE Commented_Out (
   a_ IN VARCHAR2 )
IS
BEGIN
   NULL;
END Commented_Out;
*/

PROCEDURE Forward_Only___ (
   order_no_ IN VARCHAR2 )
IS
BEGIN
   NULL;
END Forward_Only___;

-------------------- LU SPECIFIC PUBLIC METHODS -----------------------------

--  Set_Released
--    Releases the order when it is complete.
PROCEDURE Set_Released (
   order_no_ IN VARCHAR2 )
IS
BEGIN
   Widget_Help_SYS.Add_Line(order_no_, 'released');
END Set_Released;

--  Get_Total
--    Order total.
FUNCTION Get_Total (
   order_no_ IN VARCHAR2 ) RETURN NUMBER
IS
BEGIN
   RETURN 1;
END Get_Total;

--  Get_Total
--    Order total.
FUNCTION Get_Total (
   order_no_ IN VARCHAR2,
   currency_ IN VARCHAR2 DEFAULT NULL ) RETURN NUMBER
IS
BEGIN
   RETURN 2;
END Get_Total;

PROCEDURE Refresh IS
BEGIN
   NULL;
END Refresh;

PROCEDURE Release_Blocked__(
   order_no_ IN VARCHAR2 )
IS
BEGIN
   Widget_Order_API.Set_Released(order_no_);
END Release_Blocked__;
